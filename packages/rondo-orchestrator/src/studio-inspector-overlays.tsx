import {
  mutedTiny,
  catalogScrim,
  centerPane,
  centerStack,
  centerTabPanel,
  switchingBanner,
  paneLoadingDim,
  inspectorPane,
  headerActions,
  emptyCenter,
} from './orchestrator-studio-styles.ts'
import { on, type RemixNode } from 'remix/component'
import { type EnterpriseOne } from '@tamesystems/rondo-host'
import {
  Banner,
  Button,
  DetailDrawer,
  ModalDialog,
  segmentedPanelId,
  segmentedTabId,
  TextInput,
} from '@tamesystems/rondo-ui'
import { AiArchitectModal } from './AiArchitectModal.tsx'
import { type DraftScope, type ScopedDraftCasCorruptEntry } from './draft-workspace.ts'
import * as SM from './step-mappings-model.ts'
import type { WirePatch } from './graph-ir.ts'
import { OutgoingWireDiffDrawer } from './OutgoingWireDiffDrawer.tsx'
import {
  blockLiveRun,
  executeConfirmedLiveAction,
  reconcileUnconfirmedLiveOutcome,
} from './live-dispatch.ts'
import { readOnlyStepKeys } from './FlowCanvas.tsx'
import { buildFlowTree } from './flow-tree.ts'
import {
  getStepKindSpec,
  type OrchestrationDocument,
  type OrchestrationStepNode,
} from './graph-ir.ts'
import { buildSampleContractPayload, traceOrchestrationImpact } from './impact.ts'
import * as lifecycle from './lifecycle-permissions.ts'
import {
  documentPermissions,
  LifecycleModal,
  type LifecycleWriteAction,
} from './LifecycleModal.tsx'
import { riskPreflightCopy, renderInspector, type InspectorKind } from './OrchestratorPanels.tsx'
import { studioModalOf } from './studio-chrome-fsm.ts'
import { type StudioReadClient } from './studio-client.ts'
import { type StudioWriteClient } from './studio-write-client.ts'
import { type ExecutionPreflightDecision } from './test-suites.ts'
import { findComponentDescriptor, type UdoCatalogItem } from './udo-catalog.ts'
import {
  applyWorkbenchLifecycleUpdate,
  applyWorkbenchSaveReply,
  CANVAS_SELECTION_NONE,
  canRedoWorkbenchDoc,
  canUndoWorkbenchDoc,
  commitTicketedStepInspectorEdit,
  rebaseWorkbenchConflict,
  redoWorkbenchDoc,
  resetWorkbenchDraft,
  selectCanvasStep,
  selectedStepKeyOf,
  undoWorkbenchDoc,
  viewOrchestrationBaseline,
  viewOrchestrationDraft,
  stepNodeKeyMap,
  type CanvasSelection,
  type WorkbenchAsyncTicket,
  type WorkbenchDoc,
} from './workbench-doc.ts'
import {
  activeConnectionSecrets,
  CATALOG_BREAKPOINT,
  createNewServiceDraftId,
  hasOpenDrawer,
  INSPECTOR_BREAKPOINT,
  isCompactChrome,
  isDenseChrome,
  isNarrow,
  makeComponentSearch,
  NEW_SERVICE,
  newServiceClaimTargetId,
  writePersistedNewServiceDraftId,
  canWidenInspector,
  type OrchestratorStudioProps,
  type StudioWorkbenchState,
} from './studio-workbench-types.ts'
import {
  buildDraftScopeForUdo,
  buildPreservedDraftBundle,
  captureDocumentTicket,
  casDraft,
  catalogReader,
  commitOrchestrationEdit,
  commitOrchestrationWirePatches,
  depsKey,
  dispatchCanvasAction,
  dispatchChrome,
  editContextOf,
  exportBundle,
  findStepBySelection,
  hydrateExecutionRiskInBackground,
  invalidateDeploymentGraph,
  isDocumentTicketCurrent,
  LIVE_HOST,
  parseJsonPayloadObject,
  treeKey,
  udoKey,
} from './studio-workbench-core.ts'
import {
  drillIntoUdoItem,
  openStepReferencedUdo,
  renderCatalogSidebar,
  syncCatalogFamilyAfterNavigation,
} from './studio-catalog.tsx'
import { renderActiveStudioTab, studioCanvasAttention } from './studio-tabs.tsx'

export function renderAiArchitectOverlay(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  onRender: () => void,
): RemixNode {
  if (studioModalOf(st.chrome) !== 'aiArchitectModal') {
    return null
  }
  return (
    <AiArchitectModal
      studioClient={client}
      onApplyBlueprint={(result) => {
        if (st.doc?.family === 'orchestration') {
          commitOrchestrationEdit(st, captureDocumentTicket(st), (current) => ({
            ...result.orchestration,
            omwObjectName: current.omwObjectName,
            lifecycle: current.lifecycle,
            sourceFingerprint: current.sourceFingerprint,
            rawSnapshot: current.rawSnapshot,
            ...(current.viewContext !== undefined ? { viewContext: current.viewContext } : {}),
          }))
        }
        dispatchChrome(st, { type: 'APPLY_AI_BLUEPRINT' })
        st.notice = {
          tone: 'success',
          headline: `Applied AI blueprint "${result.orchestration.name}"`,
          detail: result.summary,
        }
        onRender()
      }}
      onClose={() => {
        dispatchChrome(st, { type: 'CLOSE_MODAL' })
        onRender()
      }}
    />
  )
}

function applySaveReplyToStudio(options: {
  readonly st: StudioWorkbenchState
  readonly scope: DraftScope
  readonly currentDoc: WorkbenchDoc
  readonly ticket: WorkbenchAsyncTicket
  readonly submittedSnapshot: Readonly<Record<string, unknown>>
  readonly submittedPatches: readonly WirePatch[]
  readonly result: {
    readonly lifecycle: WorkbenchDoc['server']['lifecycle']
    readonly newFingerprint: string
  }
  readonly onRender: () => void
}): void {
  const { st, scope, currentDoc, ticket, submittedSnapshot, submittedPatches, result, onRender } =
    options
  const nextDoc = applyWorkbenchSaveReply(currentDoc, {
    snapshot: submittedSnapshot,
    fingerprint: result.newFingerprint,
    lifecycle: result.lifecycle,
    submittedPatches,
    baseFingerprint: ticket.baseFingerprint ?? currentDoc.baseFingerprint,
  })
  st.doc = nextDoc
  if (nextDoc.conflict !== undefined) {
    st.notice = {
      tone: 'warning',
      headline: 'Save completed but your local history changed while it was in flight',
      detail:
        'Your local edits were kept against the original baseline; review Diff & Source and reset the draft before saving again.',
    }
    return
  }
  if (nextDoc.editable && nextDoc.patches.length > 0) {
    st.notice = {
      tone: 'warning',
      headline: 'Additional edits were made while Save to Studio was in flight',
      detail:
        'Your newer local edits were kept on top of the saved snapshot; review Diff & Source before saving again.',
    }
    if (st.draftRevision !== null) {
      const tail = ' Your newer local edits remain in this open draft.'
      void casDraft(st, scope, { doc: nextDoc, tail }, onRender)
    }
    return
  }
  void casDraft(st, scope, 'del', onRender)
}

function invalidateSavedUdoCaches(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  udoType: UdoCatalogItem['udoType'],
  server: WorkbenchDoc['server'],
): void {
  const omwId = server.omwObjectName
  st.cache.invalidate(udoKey(udoType, omwId))
  st.cache.invalidate(depsKey(udoType, omwId))
  st.stepInputsCache.invalidate(client, omwId)
  if (server.name !== omwId) {
    st.cache.invalidate(udoKey(udoType, server.name))
    st.stepInputsCache.invalidate(client, server.name)
  }
}

function handleLifecycleWriteApplied(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly ticket: WorkbenchAsyncTicket
  readonly submittedSnapshot: Readonly<Record<string, unknown>>
  readonly submittedPatches: readonly WirePatch[]
  readonly result: {
    readonly omwObjectName: string
    readonly lifecycle: WorkbenchDoc['server']['lifecycle']
    readonly newFingerprint: string
  }
  readonly action: LifecycleWriteAction
  readonly onRender: () => void
}): void {
  const { st, client, ticket, submittedSnapshot, submittedPatches, result, action, onRender } =
    options
  if (!isDocumentTicketCurrent(st, ticket) || !st.doc) {
    return
  }
  const currentDoc = st.doc
  const desc = findComponentDescriptor(currentDoc.family)
  const scope = buildDraftScopeForUdo(
    st,
    client,
    currentDoc.family,
    currentDoc.server.omwObjectName,
  )
  invalidateDeploymentGraph(st)
  st.cache.invalidate(treeKey(currentDoc.family))
  if (
    action === 'saveAs' ||
    (result.omwObjectName && result.omwObjectName !== currentDoc.server.omwObjectName)
  ) {
    st.cache.invalidate(udoKey(desc.udoType, result.omwObjectName))
    st.cache.invalidate(depsKey(desc.udoType, result.omwObjectName))
  } else {
    invalidateSavedUdoCaches(st, client, desc.udoType, currentDoc.server)
    if (action === 'reserve' || action === 'unreserve' || action === 'publish') {
      void casDraft(st, scope, result, onRender)
      st.doc = applyWorkbenchLifecycleUpdate(currentDoc, {
        lifecycle: result.lifecycle,
        serverFingerprint: result.newFingerprint,
      })
    } else {
      applySaveReplyToStudio({
        st,
        scope,
        currentDoc,
        ticket,
        submittedSnapshot,
        submittedPatches,
        result,
        onRender,
      })
    }
  }
  hydrateExecutionRiskInBackground(
    st,
    client,
    st.doc ?? currentDoc,
    captureDocumentTicket(st),
    onRender,
  )
  syncCatalogFamilyAfterNavigation(st, client, currentDoc.family, onRender)
  onRender()
}

export function renderLifecycleOverlay(options: {
  readonly st: StudioWorkbenchState
  readonly doc: WorkbenchDoc | undefined
  readonly client: StudioReadClient
  readonly writeClient: StudioWriteClient
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, doc, client, writeClient, props, onRender } = options
  if (studioModalOf(st.chrome) !== 'lifecycleModal' || !doc) {
    return null
  }
  const usages =
    doc.family === 'orchestration'
      ? traceOrchestrationImpact(viewOrchestrationDraft(doc), props.stacks ?? [])
      : []
  return (
    <LifecycleModal
      initialTab={st.lifecycleTab}
      onDisconnectError={() => {
        if (st.isAlive()) {
          st.notice = {
            tone: 'warning',
            headline: 'Could not disconnect the comparison session',
            detail: 'Sign out of the comparison server in EnterpriseOne.',
          }
          onRender()
        }
      }}
      key={`${doc.family}:${doc.server.omwObjectName || st.newServiceDraftId || ''}:${st.docLoadId}`}
      doc={doc}
      claimTargetId={
        doc.server.omwObjectName === ''
          ? newServiceClaimTargetId(st, client, writeClient.environment)
          : undefined
      }
      onClaimResolved={(verdict) => {
        if (st.currentCatalogItem === NEW_SERVICE) {
          const nextDraftId = verdict === 'confirmed' ? undefined : createNewServiceDraftId()
          st.newServiceDraftId = nextDraftId
          writePersistedNewServiceDraftId(client, writeClient.environment, nextDraftId)
          if (verdict === 'confirmed') {
            st.docLoadId += 1
            st.currentCatalogItem = st.selectedOmwId = st.doc = undefined
            dispatchChrome(st, { type: 'CLOSE_MODAL' })
            st.notice = {
              tone: 'info',
              headline: 'New service confirmed in JD Edwards',
              detail: 'Select the saved service from the catalog to continue editing.',
            }
            invalidateDeploymentGraph(st)
            st.cache.invalidate(treeKey('orchestration'))
            syncCatalogFamilyAfterNavigation(st, client, 'orchestration', onRender)
          } else {
            st.notice = undefined
          }
          onRender()
        }
      }}
      catalogItems={st.cache.get<readonly UdoCatalogItem[]>(treeKey(doc.family))}
      dependencies={st.dependencies}
      usages={usages}
      canvasAttention={studioCanvasAttention(st, client, doc)}
      readClient={client}
      writeClient={writeClient}
      pendingConnectionSecrets={
        doc.family === 'connection' ? activeConnectionSecrets(st) : undefined
      }
      securityState={st.securityState}
      security={st.security}
      targetEnvClients={props.targetEnvClients}
      captureTicket={() => captureDocumentTicket(st)}
      isDocumentTicketCurrent={(ticket) => isDocumentTicketCurrent(st, ticket)}
      onAppliedWrite={(result, action, ticket, submittedSnapshot, submittedPatches) => {
        if (!writeClient.canWriteInEnvironment) {
          return
        }
        if (action === 'save') {
          st.connectionSecrets.clear()
        }
        handleLifecycleWriteApplied({
          st,
          client,
          ticket,
          submittedSnapshot,
          submittedPatches,
          result,
          action,
          onRender,
        })
      }}
      onClose={() => {
        dispatchChrome(st, { type: 'CLOSE_MODAL' })
        onRender()
      }}
    />
  )
}

function renderInspectorFilterField(st: StudioWorkbenchState, onRender: () => void): RemixNode {
  return (
    <TextInput
      id="orch-inspector-filter"
      type="search"
      size="sm"
      leadingIcon="search"
      ariaLabel="Find an option"
      placeholder="Find an option"
      value={st.inspectorFilter}
      onChange={(next) => {
        st.inspectorFilter = next
        onRender()
      }}
      onInputRef={(el) => {
        el.setAttribute('data-inspector-filter', 'true')
      }}
    />
  )
}

function startWireBindings(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  render: () => void,
  selectedStep?: OrchestrationStepNode,
  readOnly = false,
) {
  syncStepLiveMetadata(st, client, render)
  const searchComponents = makeComponentSearch(catalogReader(st, client, render))
  const fam = selectedStep ? getStepKindSpec(selectedStep.type)?.componentId : undefined
  const cached = fam ? (st.cache.get<readonly UdoCatalogItem[]>(treeKey(fam)) ?? []) : []
  const descriptions = lifecycle.buildComponentDescriptionIndex([...st.dependencies, ...cached])
  return {
    expandedFileIndex: st.expandedFileIndex,
    onExpandedFileChange: (idx: number | undefined) => {
      st.expandedFileIndex = idx
      render()
    },
    endOutputFilter: st.endOutputFilter,
    onEndOutputFilterChange: (f: 'all' | 'returned') => ((st.endOutputFilter = f), render()),
    exampleResponseOpen: st.exampleResponseOpen,
    onToggleExampleResponse: () => ((st.exampleResponseOpen = !st.exampleResponseOpen), render()),
    expandedEndGridKey: st.expandedEndGridKey,
    onExpandedEndGridChange: (k: string | undefined) => ((st.expandedEndGridKey = k), render()),
    scriptRuntimeAvailability: st.scriptRuntimeAvailability,
    stepLiveSync: st.stepLiveSync,
    onRetryStepLiveSync: () => retryStepLiveSync(st, client, render),
    wireMapperDocked: st.viewportWidth >= CATALOG_BREAKPOINT,
    onAddUnmappedInputs: (add: ReturnType<typeof SM.computeUnmappedInputsToAdd>) => {
      const cur = st.doc
      const key = cur?.family === 'orchestration' ? selectedStepKeyOf(cur.selection) : undefined
      if (readOnly || !key || cur?.family !== 'orchestration' || !add.transformations.length) {
        return
      }
      commitOrchestrationEdit(st, captureDocumentTicket(st), (c) => {
        const hit = [...stepNodeKeyMap(c, cur.stepIndex)].find(([, k]) => k === key)?.[0]
        if (hit) {
          const byT = new Map(add.transformations.map((t) => [t.target, t]))
          const kept = hit.transformations.map((t) => byT.get(t.target) ?? t)
          const rest = add.transformations.filter((t) => !kept.some((x) => x.target === t.target))
          Object.assign(hit, { transformations: [...kept, ...rest] })
        }
        return hit ? { ...c, inputs: [...c.inputs, ...add.inputs] } : c
      })
      render()
    },
    onPatchWire: (patches: readonly WirePatch[]) => {
      commitOrchestrationWirePatches(st, captureDocumentTicket(st), patches)
      render()
    },
    environment: client.environment,
    componentDescriptions: descriptions,
    onSearchComponents: searchComponents,
    onSearchSchedules: (q: string) => searchComponents('schedule', q),
    onOpenSchedule: (item: UdoCatalogItem) => drillIntoUdoItem(st, client, item, render),
  }
}

function selectedStepSyncTarget(st: StudioWorkbenchState) {
  const doc = st.doc?.family === 'orchestration' ? st.doc : undefined
  const step = doc ? findStepBySelection(doc, viewOrchestrationDraft(doc)) : undefined
  if (!doc || !step) {
    return undefined
  }
  const objectId = step.udoName?.trim() ?? ''
  const key = { objectId, stepId: step.id, documentRevision: doc.revision }
  return { doc, step, key, keyStr: SM.stepLiveSyncKey(key) }
}

function syncStepLiveMetadata(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  onRender: () => void,
  force = false,
): void {
  const target = selectedStepSyncTarget(st)
  if (!target) {
    st.stepLiveSyncLoad.cancel()
    st.stepLiveSync = undefined
    return
  }
  const { doc, step, key, keyStr } = target
  if (!force && st.stepLiveSync && SM.stepLiveSyncKey(st.stepLiveSync.key) === keyStr) {
    return
  }
  const [seq, ticket] = [st.stepLiveSyncLoad.begin(), captureDocumentTicket(st)]
  st.stepLiveSync = { key, status: 'checking', stepInputs: [], availableOutputs: [] }
  const snap = viewOrchestrationDraft(doc).rawSnapshot
  void SM.loadStepLiveSync(client, step, snap, key).then((next) => {
    const ok = isDocumentTicketCurrent(st, ticket) && st.stepLiveSyncLoad.isCurrent(seq)
    if (ok && selectedStepSyncTarget(st)?.keyStr === keyStr) {
      st.stepLiveSync = next
      onRender()
    }
  })
}

function retryStepLiveSync(st: StudioWorkbenchState, client: StudioReadClient, render: () => void) {
  syncStepLiveMetadata(st, client, render, true)
  render()
}

function inspectorPayload(text: string, draft: OrchestrationDocument) {
  const parsed = parseJsonPayloadObject(text)
  return parsed.ok ? parsed.value : buildSampleContractPayload(draft)
}

/** Below the inspector breakpoint a side pane is a modal drawer, not a docked column. */
export function renderSidePane(
  st: StudioWorkbenchState,
  title: string,
  pane: RemixNode,
  onClose: () => void,
): RemixNode {
  return isNarrow(st) ? (
    <DetailDrawer title={title} onClose={onClose}>
      {pane}
    </DetailDrawer>
  ) : (
    pane
  )
}

/** The inspector drawer is titled with the selected node. */
export function inspectorTitle(doc: WorkbenchDoc | undefined): string {
  if (doc?.family !== 'orchestration' || doc.selection.kind === 'none') {
    return 'Inspector'
  }
  const step = findStepBySelection(doc, viewOrchestrationDraft(doc))
  return step?.name ?? (doc.selection.kind === 'start' ? 'Start' : 'End')
}

/** Between the drawer and docked breakpoints the catalog floats over the canvas, so a scrim dims the canvas behind it. */
export function renderCatalogPane(catalog: Parameters<typeof renderCatalogSidebar>[0]): RemixNode {
  const { st, onRender } = catalog
  if (st.catalogCollapsed) {
    return null
  }
  const close = () => {
    st.catalogCollapsed = true
    onRender()
  }
  return (
    <>
      {isNarrow(st) ? null : <div role="presentation" mix={[catalogScrim, on('click', close)]} />}
      {renderSidePane(st, 'Catalog', renderCatalogSidebar(catalog), close)}
    </>
  )
}

export function renderWireDiffDrawer(st: StudioWorkbenchState, onRender: () => void): RemixNode {
  const { doc } = st
  if (!doc) {
    return null
  }
  const close = () => {
    st.wireDiffDrawerOpen = false
    onRender()
  }
  return (
    <OutgoingWireDiffDrawer
      doc={doc}
      open={st.wireDiffDrawerOpen}
      onClose={close}
      onProceedToSave={() => {
        dispatchChrome(st, { type: 'OPEN_LIFECYCLE_MODAL' })
        close()
      }}
      onOpenDiffAndSource={() => {
        dispatchChrome(st, { type: 'SELECT_TAB', tab: 'diff' })
        close()
      }}
    />
  )
}

export function renderInspectorAside(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  doc: WorkbenchDoc | undefined,
  writeClient: StudioWriteClient,
  onRender: () => void,
): RemixNode {
  const canWiden = canWidenInspector(st.viewportWidth, st.catalogCollapsed)
  const shell = {
    securityState: st.securityState,
    security: st.security,
    filterQuery: st.inspectorFilter,
    filterField: renderInspectorFilterField(st, onRender),
    openSections: st.inspectorOpenSections,
    inspectorWide: st.inspectorWide && canWiden,
    inDrawer: isNarrow(st),
    canWidenInspector: canWiden,
    onToggleInspectorWidth: () => {
      st.inspectorWide = !st.inspectorWide
      onRender()
    },
    onToggleSection: (kind: InspectorKind, id: string) => {
      const open = st.inspectorOpenSections[kind]
      const next = open.includes(id) ? open.filter((x) => x !== id) : [...open, id]
      st.inspectorOpenSections = { ...st.inspectorOpenSections, [kind]: next }
      onRender()
    },
    onClearFilter: () => {
      st.inspectorFilter = ''
      onRender()
    },
  }
  let content: RemixNode = shell.filterField
  if (doc) {
    const permissions = documentPermissions({ doc, writeClient, ...shell })
    if (doc.family === 'orchestration') {
      const draft = viewOrchestrationDraft(doc)
      const selectedStep = findStepBySelection(doc, draft)
      const selectedKey = selectedStepKeyOf(doc.selection)
      const readOnly =
        selectedKey !== undefined &&
        readOnlyStepKeys(buildFlowTree(draft.rawSnapshot, doc.stepIndex)).has(selectedKey)
      const editStep = (updater: (step: OrchestrationStepNode) => OrchestrationStepNode): void => {
        if (!readOnly && st.doc?.family === 'orchestration' && selectedKey !== undefined) {
          const result = commitTicketedStepInspectorEdit(
            st.doc,
            captureDocumentTicket(st),
            editContextOf(st),
            selectedKey,
            updater,
          )
          st.doc = result.doc
        }
        onRender()
      }
      content = renderInspector({
        ...shell,
        doc: draft,
        componentId: doc.family,
        selection: doc.selection,
        step: selectedStep,
        readOnly,
        permissions,
        monitorUrl: st.monitorUrl,
        wireMapperOpen: st.wireMapperOpen,
        samplePayload: inspectorPayload(st.payloadText, draft),
        expandedMappingIndex: st.expandedMappingIndex,
        expandedInputIndex: st.expandedInputIndex,
        exampleRequestOpen: st.exampleRequestOpen,
        ...startWireBindings(st, client, onRender, selectedStep, readOnly),
        onClose: () => {
          dispatchCanvasAction(st, { kind: 'select', to: CANVAS_SELECTION_NONE })
          onRender()
        },
        onReserve: () => {
          dispatchChrome(st, { type: 'OPEN_LIFECYCLE_MODAL' })
          onRender()
        },
        onToggleWireMapper: () => {
          st.wireMapperOpen = !st.wireMapperOpen
          onRender()
        },
        onToggleMappingRow: (idx) => {
          st.expandedMappingIndex = idx
          onRender()
        },
        onExpandedInputChange: (idx) => {
          st.expandedInputIndex = idx
          onRender()
        },
        onToggleExampleRequest: () => {
          st.exampleRequestOpen = !st.exampleRequestOpen
          onRender()
        },
        onOpenStepUdo: (step) =>
          openStepReferencedUdo(st, client, step, draft.productCode, onRender),
        onUpdateStep: (updater) => editStep(updater),
        onUpsertTransformation: (index, tr) =>
          editStep((step) => ({
            ...step,
            transformations:
              index === undefined || index < 0 || index >= step.transformations.length
                ? [...step.transformations, tr]
                : step.transformations.map((existing, i) => (i === index ? tr : existing)),
          })),
        onRemoveTransformation: (index) => {
          st.expandedMappingIndex = undefined
          editStep((step) => ({
            ...step,
            transformations: step.transformations.filter((_, i) => i !== index),
          }))
        },
        onUpdateInputs: (fn) => {
          commitOrchestrationEdit(st, captureDocumentTicket(st), (c) => ({
            ...c,
            inputs: fn(c.inputs),
          }))
          onRender()
        },
        onSelectStep: (id) => {
          const key = [...stepNodeKeyMap(draft, doc.stepIndex)].find(([s]) => s.id === id)?.[1]
          if (key) {
            dispatchCanvasAction(st, { kind: 'select', to: selectCanvasStep(key) })
          }
          onRender()
        },
      })
    }
  }
  return (
    <aside
      mix={[inspectorPane, ...(st.loadingItem ? [paneLoadingDim] : [])]}
      aria-label="Step and Orchestration Inspector"
      aria-busy={st.loadingItem ? 'true' : undefined}
    >
      {content}
    </aside>
  )
}

function nextPaneCollapsedForBreakpoint(
  wasWide: boolean,
  isWide: boolean,
  collapsed: boolean,
): boolean {
  if (wasWide && !isWide) {
    return true
  }
  if (!wasWide && isWide) {
    return false
  }
  return collapsed
}

export function bindResponsiveInspector(
  signal: AbortSignal,
  getState: () => StudioWorkbenchState | undefined,
  onRender: () => void,
): void {
  if (typeof window === 'undefined') {
    return
  }
  let wasInspectorWide = window.innerWidth >= INSPECTOR_BREAKPOINT
  let wasCatalogWide = window.innerWidth >= CATALOG_BREAKPOINT
  const onResize = () => {
    const st = getState()
    if (!st) {
      return
    }
    const width = window.innerWidth
    const prevCanWiden = canWidenInspector(st.viewportWidth, st.catalogCollapsed)
    const isInspectorWide = width >= INSPECTOR_BREAKPOINT
    const isCatalogWide = width >= CATALOG_BREAKPOINT
    const nextInspector = nextPaneCollapsedForBreakpoint(
      wasInspectorWide,
      isInspectorWide,
      st.inspectorCollapsed,
    )
    const nextCatalog = nextPaneCollapsedForBreakpoint(
      wasCatalogWide,
      isCatalogWide,
      st.catalogCollapsed,
    )
    const compactChanged =
      isCompactChrome(width) !== isCompactChrome(st.viewportWidth) ||
      isDenseChrome(width) !== isDenseChrome(st.viewportWidth)
    st.viewportWidth = width
    const nextCanWiden = canWidenInspector(width, nextCatalog)
    const changed =
      compactChanged ||
      nextInspector !== st.inspectorCollapsed ||
      nextCatalog !== st.catalogCollapsed ||
      nextCanWiden !== prevCanWiden ||
      isInspectorWide !== wasInspectorWide ||
      (st.wireMapperOpen && isCatalogWide !== wasCatalogWide)
    st.inspectorCollapsed = nextInspector
    st.catalogCollapsed = nextCatalog
    wasInspectorWide = isInspectorWide
    wasCatalogWide = isCatalogWide
    if (changed) {
      onRender()
    }
  }
  window.addEventListener('resize', onResize)
  signal.addEventListener('abort', () => window.removeEventListener('resize', onResize), {
    once: true,
  })
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable ||
    target.closest('[contenteditable="true"], [contenteditable=""]') !== null
  )
}

function activeEventElement(event: KeyboardEvent): Element | null {
  if (event.target instanceof Element) {
    return event.target
  }
  return typeof document !== 'undefined' ? document.activeElement : null
}

function findSelectedFlowNode(root: ParentNode, selection: CanvasSelection): HTMLElement | null {
  if (selection.kind === 'none') {
    return null
  }
  if (selection.kind === 'start' || selection.kind === 'end') {
    return root.querySelector<HTMLElement>(`[data-flow-node="${selection.kind}"]`)
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-flow-node="step"]')) {
    if (el.getAttribute('data-flow-node-key') === selection.key) {
      return el
    }
  }
  return null
}

function handleInspectorEscape(
  event: KeyboardEvent,
  st: StudioWorkbenchState,
  root: ParentNode,
  onRender: () => void,
): boolean {
  const activeEl = activeEventElement(event)
  if (
    activeEl?.closest('aside[aria-label="Step and Orchestration Inspector"]') === null ||
    !activeEl
  ) {
    return false
  }
  if (st.inspectorFilter !== '') {
    event.preventDefault()
    st.inspectorFilter = ''
    onRender()
    return true
  }
  if (st.doc?.family === 'orchestration' && st.doc.selection.kind !== 'none') {
    const selectedNode = findSelectedFlowNode(root, st.doc.selection)
    if (selectedNode) {
      event.preventDefault()
      selectedNode.focus()
      return true
    }
  }
  return false
}

function handleStudioEscapeKey(
  event: KeyboardEvent,
  st: StudioWorkbenchState,
  root: ParentNode,
  onRender: () => void,
): void {
  const prev = st.chrome
  dispatchChrome(st, { type: 'ESCAPE' })
  if (prev !== st.chrome) {
    onRender()
    return
  }
  if (handleInspectorEscape(event, st, root, onRender)) {
    return
  }
  if (st.highlightedVariable !== undefined) {
    st.highlightedVariable = undefined
    onRender()
  } else if (st.doc?.family === 'orchestration' && st.doc.selection.kind !== 'none') {
    dispatchCanvasAction(st, { kind: 'select', to: CANVAS_SELECTION_NONE })
    onRender()
  }
}

function handleStudioSlashKey(
  event: KeyboardEvent,
  st: StudioWorkbenchState,
  root: ParentNode,
): boolean {
  if (
    event.key !== '/' ||
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    studioModalOf(st.chrome) !== 'idle' ||
    isEditableTarget(activeEventElement(event))
  ) {
    return false
  }
  const filter = root.querySelector<HTMLElement>('[data-inspector-filter="true"]')
  if (filter) {
    event.preventDefault()
    filter.focus()
  }
  return true
}

function resolveNextDocForUndoRedo(
  doc: WorkbenchDoc,
  event: KeyboardEvent,
): WorkbenchDoc | undefined {
  const key = event.key.toLowerCase()
  if (key === 'z' && !event.shiftKey && canUndoWorkbenchDoc(doc)) {
    return undoWorkbenchDoc(doc)
  }
  if (((key === 'z' && event.shiftKey) || key === 'y') && canRedoWorkbenchDoc(doc)) {
    return redoWorkbenchDoc(doc)
  }
  return undefined
}

function handleStudioUndoRedoKey(
  event: KeyboardEvent,
  st: StudioWorkbenchState,
  onRender: () => void,
): void {
  if (isEditableTarget(event.target)) {
    return
  }
  const doc = st.doc
  if (!doc || (!event.metaKey && !event.ctrlKey)) {
    return
  }
  const nextDoc = resolveNextDocForUndoRedo(doc, event)
  if (nextDoc) {
    event.preventDefault()
    st.doc = nextDoc
    onRender()
  }
}

export function bindStudioKeyboardShortcuts(
  signal: AbortSignal,
  getState: () => StudioWorkbenchState | undefined,
  getRootEl: () => HTMLElement | undefined,
  isActive: () => boolean,
  onRender: () => void,
): void {
  if (typeof window === 'undefined') {
    return
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const st = getState()
    if (!isActive() || !st) {
      return
    }
    const root: ParentNode = getRootEl() ?? document
    if (event.key === 'Escape') {
      // An open drawer owns Escape; the studio must not also clear the selection behind it.
      if (hasOpenDrawer(st)) {
        return
      }
      handleStudioEscapeKey(event, st, root, onRender)
      return
    }
    if (handleStudioSlashKey(event, st, root)) {
      return
    }
    handleStudioUndoRedoKey(event, st, onRender)
  }
  window.addEventListener('keydown', onKeyDown)
  signal.addEventListener('abort', () => window.removeEventListener('keydown', onKeyDown), {
    once: true,
  })
}

function conflictHeadlineFor(reason: NonNullable<WorkbenchDoc['conflict']>['reason']): string {
  switch (reason) {
    case 'draft-baseline-mismatch':
      return 'Local draft was saved against an older EnterpriseOne snapshot'
    case 'draft-structure-unverified':
      return 'Saved local draft cannot be applied safely to the latest server snapshot'
    case 'lifecycle-server-changed':
      return 'Server snapshot changed while your draft was open'
    case 'patch-replay-failed':
      return 'Saved local draft could not be replayed onto the latest server snapshot'
    case 'save-history-diverged':
      return 'Save completed but local history changed during the save'
  }
}

function conflictRequiresExplicitReset(
  reason: NonNullable<WorkbenchDoc['conflict']>['reason'],
): boolean {
  return (
    reason === 'draft-structure-unverified' ||
    reason === 'patch-replay-failed' ||
    reason === 'save-history-diverged'
  )
}

function conflictGuidanceFor(conflict: NonNullable<WorkbenchDoc['conflict']>): string {
  if (conflict.reason === 'draft-structure-unverified') {
    return `${conflict.detail ?? 'Saved local draft could not be verified against the latest server snapshot.'} The saved draft was kept for export or reset and was not applied.`
  }
  if (conflict.reason === 'patch-replay-failed') {
    return `Saved draft baseline ${conflict.baseFingerprint} could not apply onto server snapshot ${conflict.serverFingerprint}${conflict.detail ? ` (${conflict.detail})` : ''}. The saved draft was kept for export or reset.`
  }
  if (conflict.reason === 'save-history-diverged') {
    return `Save completed on the server at snapshot ${conflict.serverFingerprint}, but your local history no longer matched the submitted edits. Your local baseline ${conflict.baseFingerprint} is preserved for review; reset the draft to load the saved server snapshot.`
  }
  return `Draft baseline ${conflict.baseFingerprint} differs from server snapshot ${conflict.serverFingerprint}. Review Diff & Source before saving, or reset to the server snapshot.`
}

function renderBaselineConflictBanner(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  doc: WorkbenchDoc | undefined,
  props: OrchestratorStudioProps,
  onRender: () => void,
): RemixNode {
  if (!doc?.conflict) {
    return null
  }
  const conflict = doc.conflict
  const scope = buildDraftScopeForUdo(st, client, doc.family, doc.server.omwObjectName)
  const guidance = conflictGuidanceFor(conflict)
  const preservedDraft = conflict.preservedDraft
  return (
    <Banner
      tone="warning"
      headline={conflictHeadlineFor(conflict.reason)}
      guidance={guidance}
      action={
        <div mix={headerActions}>
          {preservedDraft !== undefined ? (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                const bundle = buildPreservedDraftBundle(preservedDraft)
                const label = `saved draft for ${bundle.omwObjectName}`
                const detail = 'The saved draft was not applied to the latest server snapshot.'
                void exportBundle(st, props, bundle, label, detail, onRender)
              }}
            >
              Export saved draft
            </Button>
          ) : null}
          {!conflictRequiresExplicitReset(conflict.reason) ? (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                const rebased = rebaseWorkbenchConflict(doc)
                if (st.draftRevision !== null) {
                  void casDraft(st, scope, { doc: rebased }, onRender, () => {
                    st.doc = rebased
                  })
                  return
                }
                st.doc = rebased
                onRender()
              }}
            >
              Keep edits on latest baseline
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              void casDraft(st, scope, 'del', onRender, () => {
                st.connectionSecrets.clear()
                st.doc = resetWorkbenchDraft(st.doc ?? doc)
              })
            }}
          >
            Reset draft to server
          </Button>
        </div>
      }
    />
  )
}

function describeUnreadableDrafts(entries: readonly ScopedDraftCasCorruptEntry[]): string {
  const lines = entries.map((entry) => `${entry.key.split('::').at(-1)}: ${entry.reason}`)
  return `These drafts were not loaded and remain in browser storage. ${lines.join(' ')}`
}

function renderCenterStatusBanners(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  doc: WorkbenchDoc | undefined,
  props: OrchestratorStudioProps,
  onRender: () => void,
): RemixNode {
  return (
    <>
      {st.loadingItem && doc !== undefined ? (
        <div mix={switchingBanner} role="status" aria-live="polite">
          Loading {st.currentCatalogItem?.name ?? 'orchestration'}…
        </div>
      ) : null}
      {[...st.catalogCoverage.values(), st.dependencyCoverage].map((read) =>
        read?.diagnostic ? (
          <Banner
            tone="warning"
            headline="Incomplete coverage — trail stops here"
            guidance={`${read.scope}: ${read.diagnostic}${read.skippedCount ? ` Skipped entries: ${read.skippedCount}.` : ''}`}
          />
        ) : null,
      )}
      {st.error ? (
        <Banner tone="danger" headline="Studio request failed" guidance={st.error} />
      ) : null}
      {renderBaselineConflictBanner(st, client, doc, props, onRender)}
      {[...st.unconfirmedLiveOutcomes.values()].map((entry) => (
        <Banner
          key={entry.scopeKey}
          tone="warning"
          headline={entry.headline}
          guidance={entry.detail}
          action={
            <Button
              size="sm"
              variant="secondary"
              onPress={() => void reconcileUnconfirmedLiveOutcome(st, entry.scopeKey, onRender)}
            >
              Mark reconciled
            </Button>
          }
        />
      ))}
      {st.unreadableDrafts.length > 0 ? (
        <Banner
          tone="warning"
          headline="Some saved local drafts could not be read"
          guidance={describeUnreadableDrafts(st.unreadableDrafts)}
          action={
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                st.unreadableDrafts = []
                onRender()
              }}
            >
              Dismiss
            </Button>
          }
        />
      ) : null}
      {st.notice ? (
        <Banner
          tone={st.notice.tone}
          headline={st.notice.headline}
          guidance={st.notice.detail}
          action={
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                st.notice = undefined
                onRender()
              }}
            >
              Dismiss
            </Button>
          }
        />
      ) : null}
    </>
  )
}

export function renderCenterMainPane(options: {
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly writeClient: StudioWriteClient
  readonly doc: WorkbenchDoc | undefined
  readonly props: OrchestratorStudioProps
  readonly onRender: () => void
}): RemixNode {
  const { st, client, writeClient, doc, props, onRender } = options
  return (
    <main mix={centerPane} aria-busy={st.loadingItem ? 'true' : undefined}>
      {renderCenterStatusBanners(st, client, doc, props, onRender)}
      {doc ? (
        <div
          role="tabpanel"
          id={segmentedPanelId('orch-studio', st.chrome.context.activeTab)}
          aria-labelledby={segmentedTabId('orch-studio', st.chrome.context.activeTab)}
          mix={st.loadingItem ? [centerTabPanel, paneLoadingDim] : centerTabPanel}
        >
          {renderActiveStudioTab({ st, client, writeClient, doc, props, onRender })}
        </div>
      ) : (
        <div mix={emptyCenter}>
          {st.loadingItem
            ? 'Loading UDO definition…'
            : 'Select a UDO from the left catalog to inspect its flow, dependencies, and Stack impact.'}
        </div>
      )}
    </main>
  )
}

function renderLiveRunConfirmBody(
  preflight: ExecutionPreflightDecision,
  isSuite: boolean,
  envLabel: string,
): RemixNode {
  const risk = preflight.riskAssessment
  return (
    <div mix={centerStack}>
      <p mix={mutedTiny}>{risk.riskReason}</p>
      {risk.unresolvedRefs.length > 0 ? (
        <Banner
          tone="warning"
          headline="Unresolved linked UDO dependencies"
          guidance={`Could not verify read-only status for: ${risk.unresolvedRefs.join(', ')}.`}
        />
      ) : null}
      {preflight.warnings.map((warning, idx) => (
        <Banner
          key={`warn-${idx}`}
          tone="warning"
          headline="Deployed EnterpriseOne definition will run"
          guidance={warning}
        />
      ))}
      {isSuite ? (
        <p mix={mutedTiny}>
          {
            'Live tests skip local rule overrides and duplicate inputs. The suite stops if a run fails or EnterpriseOne does not confirm it.'
          }
        </p>
      ) : (
        <p mix={mutedTiny}>
          Verify your input values before executing against <strong>{envLabel}</strong>. Use{' '}
          <strong>Start dry run</strong> to validate inputs without modifying EnterpriseOne.
        </p>
      )}
    </div>
  )
}

export function renderLiveRunConfirmModal(options: {
  readonly st: StudioWorkbenchState
  readonly doc: WorkbenchDoc | undefined
  readonly client: StudioReadClient
  readonly enterpriseOne: EnterpriseOne | undefined
  readonly onRender: () => void
}): RemixNode {
  const { st, doc, client, enterpriseOne, onRender } = options
  if (
    studioModalOf(st.chrome) !== 'liveRunConfirmModal' ||
    doc?.family !== 'orchestration' ||
    !enterpriseOne
  ) {
    return null
  }
  const pending = st.pendingLiveAction
  if (!pending) {
    return null
  }
  const original = viewOrchestrationBaseline(doc)
  const isSuite = pending.action === 'suite'
  const envLabel = (enterpriseOne.user.environment || client.environment || 'AIS')
    .trim()
    .toUpperCase()
  const preflight = pending.review.decision
  const verb = pending.action === 'debug' ? 'Debug' : 'Run'
  const title = isSuite
    ? `Run live tests (${st.testCases.length} cases) for "${original.name}" on ${envLabel}?`
    : `${verb} "${original.name}" live on ${envLabel}?`
  const closeModal = () => {
    st.pendingLiveAction = undefined
    dispatchChrome(st, { type: 'CLOSE_MODAL' })
    onRender()
  }
  return (
    <ModalDialog
      title={title}
      subtitle={`Deployed OMW ID: ${original.omwObjectName} · Risk: ${riskPreflightCopy(preflight.riskAssessment.riskLevel).badgeLabel}`}
      onCancel={closeModal}
      footer={
        <>
          <Button size="sm" variant="secondary" onPress={closeModal}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="danger"
            onPress={() => {
              if (st.pendingLiveAction !== pending) {
                blockLiveRun(st)
                onRender()
                return
              }
              closeModal()
              void executeConfirmedLiveAction(LIVE_HOST, st, pending.action, onRender, pending)
            }}
          >
            {isSuite ? 'Run live tests now' : 'Run live now'}
          </Button>
        </>
      }
    >
      {renderLiveRunConfirmBody(preflight, isSuite, envLabel)}
    </ModalDialog>
  )
}
