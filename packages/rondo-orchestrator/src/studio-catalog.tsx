import {
  facetRow,
  sidebar,
  sidebarTopControls,
  sidebarHeader,
  railSectionTitle,
  railStatusMeta,
  familyPickerRow,
  catalogFilterGroup,
  catalogFilterLabel,
  catalogList,
  catalogItemBtn,
  catalogItemActive,
  catalogItemFooter,
  catalogItemName,
  catalogBadgeWrap,
  catalogItemId,
  catalogItemSub,
  mutedSmall,
} from './orchestrator-studio-styles.ts'
import { on, type RemixNode } from 'remix/component'
import { assert, errorMessage } from '@tamesystems/rondo-host'
import { runStudioDurableIntent, studioBlankCreationScopeKey } from '@tamesystems/rondo-stacks/core'
import { Banner, Button, Select, StatusBadge, TextInput, ToggleButton } from '@tamesystems/rondo-ui'
import { buildDraftScopeKey } from './draft-workspace.ts'
import {
  extractJdeFootprint,
  filterCatalogFaceted,
  searchAcrossStudioCatalogWithCoverage,
  type JdeObjectTouchpoint,
} from './explorer.ts'
import { getStepKindSpec, type OrchestrationStepNode } from './graph-ir.ts'
import { lifecycleDraftFingerprint } from './LifecycleModal.tsx'
import { type StudioReadClient, type StudioSingleUdoResponse } from './studio-client.ts'
import {
  isWriteAllowedEnvironment,
  StudioConflictError,
  type StudioWriteResult,
  type StudioWriteClient,
} from './studio-write-client.ts'
import {
  findComponentDescriptor,
  formatLifecycleLabel,
  matchComponentByUdo,
  STUDIO_COMPONENTS,
  type StudioComponentId,
  type UdoCatalogItem,
  type UdoDependencyRef,
} from './udo-catalog.ts'
import {
  activeWorkbenchPatches,
  applyWorkbenchSaveReply,
  currentWireSnapshot,
  validateNewServiceSaveToolsEvidence,
  toLifecycleEnvelope,
  viewOrchestrationDraft,
  workbenchDocumentIdentity,
  type WorkbenchDoc,
} from './workbench-doc.ts'
import { readWorkflowEditorModel } from './workflow-editor-model.ts'
import {
  CATALOG_BREAKPOINT,
  isBlankNewUdo,
  isNarrow,
  NEW_SERVICE,
  newServiceClaimTargetId,
  NON_CREATABLE_FAMILIES,
  writePersistedNewServiceDraftId,
  type DocumentActionOptions,
  type StudioWorkbenchState,
} from './studio-workbench-types.ts'
import {
  adoptPendingBlankClaim,
  buildDraftScopeForUdo,
  captureDocumentTicket,
  catalogReader,
  dispatchChrome,
  findUnresolvedNewServiceTargetId,
  invalidateDeploymentGraph,
  isDocumentTicketCurrent,
  isSessionTicketCurrent,
  loadComponentCatalog,
  loadSelectedUdo,
  prefetchCatalogItem,
  treeKey,
  udoKey,
} from './studio-workbench-core.ts'

function formatCatalogItemName(name: string): string {
  return name.startsWith('JDE_ORCH_') ? name.slice('JDE_ORCH_'.length) : name
}

function isSelectedItem(st: StudioWorkbenchState, item: UdoCatalogItem): boolean {
  return st.selectedOmwId === item.omwObjectName && st.currentCatalogItem?.udoType === item.udoType
}

function renderCatalogItemsList(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  filteredItems: readonly UdoCatalogItem[],
  onRender: () => void,
): RemixNode {
  if (st.loadingCatalog) {
    return <div mix={mutedSmall}>Loading the catalog…</div>
  }
  if (filteredItems.length === 0) {
    if ([...st.catalogCoverage.values()].some((read) => read.diagnostic)) {
      return <div mix={mutedSmall}>Incomplete coverage</div>
    }
    return <div mix={mutedSmall}>No matching UDO definitions found.</div>
  }
  const draftFlags = new Set<string>()
  for (const item of filteredItems) {
    const scope = buildDraftScopeForUdo(st, client, item.componentId, item.omwObjectName)
    if (st.catalogDraftScopeKeys.has(buildDraftScopeKey(scope))) {
      draftFlags.add(udoKey(item.udoType, item.omwObjectName))
    }
  }
  const allUniformShared = filteredItems.every(
    (item) =>
      item.lifecycle === 'shared' && !draftFlags.has(udoKey(item.udoType, item.omwObjectName)),
  )
  return filteredItems.map((item) => {
    const key = udoKey(item.udoType, item.omwObjectName)
    const hasDraft = draftFlags.has(key)
    const showBadge = hasDraft || !allUniformShared || item.lifecycle !== 'shared'
    return (
      <button
        key={key}
        type="button"
        mix={[
          catalogItemBtn,
          ...(isSelectedItem(st, item) ? [catalogItemActive] : []),
          on('pointerenter', () => {
            prefetchCatalogItem(st, client, item)
          }),
          on('focus', () => {
            prefetchCatalogItem(st, client, item)
          }),
          on('click', () => {
            if (typeof window !== 'undefined' && window.innerWidth < CATALOG_BREAKPOINT) {
              st.catalogCollapsed = true
            }
            void loadSelectedUdo(st, client, item, onRender)
          }),
        ]}
      >
        <div mix={catalogItemName} title={item.name}>
          {formatCatalogItemName(item.name)}
        </div>
        <div mix={catalogItemFooter}>
          {item.category ? (
            <span mix={catalogItemSub} title={item.category}>
              {item.category}
            </span>
          ) : null}
          <code mix={catalogItemId}>{item.omwObjectName}</code>
          {showBadge ? (
            <span mix={catalogBadgeWrap}>
              <StatusBadge
                tone={item.lifecycle === 'shared' && !hasDraft ? 'success' : 'warning'}
                icon={item.lifecycle === 'shared' && !hasDraft ? 'checkCircle' : 'clock'}
                label={hasDraft ? 'Draft' : formatLifecycleLabel(item.lifecycle)}
              />
            </span>
          ) : null}
        </div>
      </button>
    )
  })
}

export function syncCatalogFamilyAfterNavigation(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  targetComponentId: StudioComponentId,
  onRender: () => void,
): void {
  if (st.globalSearchMode) {
    return
  }
  const seq = st.familySyncLoad.begin()
  const ticket = captureDocumentTicket(st)
  void catalogReader(st, client)
    .listComponentTree(targetComponentId)
    .then((items) => {
      if (
        isSessionTicketCurrent(st, ticket) &&
        st.familySyncLoad.isCurrent(seq) &&
        st.componentId === targetComponentId
      ) {
        st.items = items
        onRender()
      }
    })
    .catch((error: unknown) => {
      if (isSessionTicketCurrent(st, ticket)) {
        st.error = errorMessage(error)
        onRender()
      }
    })
}

export function drillIntoUdoItem(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  target: UdoCatalogItem,
  onRender: () => void,
): void {
  if (st.currentCatalogItem && st.currentCatalogItem.omwObjectName !== target.omwObjectName) {
    st.navTrail = [...st.navTrail.slice(-11), st.currentCatalogItem]
  }
  const familyChanged = st.componentId !== target.componentId
  st.componentId = target.componentId
  dispatchChrome(st, { type: 'RESET_FOR_UDO' })
  if (familyChanged) {
    syncCatalogFamilyAfterNavigation(st, client, target.componentId, onRender)
  }
  void loadSelectedUdo(st, client, target, onRender)
}

export function navigateBackBreadcrumb(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  index: number,
  onRender: () => void,
): void {
  const target = st.navTrail[index]
  if (!target) {
    return
  }
  st.navTrail = st.navTrail.slice(0, index)
  const familyChanged = st.componentId !== target.componentId
  st.componentId = target.componentId
  dispatchChrome(st, { type: 'RESET_FOR_UDO' })
  if (familyChanged) {
    syncCatalogFamilyAfterNavigation(st, client, target.componentId, onRender)
  }
  void loadSelectedUdo(st, client, target, onRender)
}

export function openStepReferencedUdo(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  step: OrchestrationStepNode,
  productCode: string,
  onRender: () => void,
): void {
  const targetName = step.udoName?.trim()
  if (!targetName) {
    return
  }
  const spec = getStepKindSpec(step.type)
  const fallback = spec?.wireType === 'ServiceRequest' ? 'SREQ' : undefined
  const expected = spec?.componentId ? findComponentDescriptor(spec.componentId).udoType : fallback
  const reference = `${expected ?? 'UDO'} "${targetName}"`
  const navSeq = st.navSearchLoad.begin()
  const navTicket = captureDocumentTicket(st)
  function open(matchedDep: UdoDependencyRef | UdoCatalogItem) {
    if ('componentId' in matchedDep) {
      drillIntoUdoItem(st, client, matchedDep, onRender)
      return
    }
    const desc = matchComponentByUdo(matchedDep.udoType, matchedDep.udoSubtype)
    if (desc) {
      drillIntoUdoItem(
        st,
        client,
        {
          componentId: desc.id,
          udoType: desc.udoType,
          udoSubtype: desc.udoSubtype,
          omwObjectName: matchedDep.omwObjectName,
          name: matchedDep.name,
          description: matchedDep.description ?? '',
          productCode,
          group: 'Shared',
          lifecycle: matchedDep.lifecycle ?? 'shared',
        },
        onRender,
      )
    } else {
      warn(`${reference} not found`)
    }
  }
  const typed = (item: { udoType: string }) => !expected || item.udoType === expected
  const dependencies = st.dependencies.filter(typed)
  const dependency = dependencies.find((d) => d.omwObjectName === targetName)
  if (dependency && matchComponentByUdo(dependency.udoType, dependency.udoSubtype)) {
    return open(dependency)
  }
  const families = STUDIO_COMPONENTS.filter(typed).map((component) => component.id)
  function warn(headline: string) {
    st.notice = { tone: 'warning', headline, detail: 'Check the target UDO name and try again.' }
    onRender()
  }
  void searchAcrossStudioCatalogWithCoverage(catalogReader(st, client), targetName, families).then(
    ({ items, incompleteFamilies }) => {
      if (!isDocumentTicketCurrent(st, navTicket) || !st.navSearchLoad.isCurrent(navSeq)) {
        return
      }
      const found = items.filter(typed)
      const byId = found.find((item) => item.omwObjectName === targetName)
      // An object name is unique within one type, so an unreadable family cannot change that match.
      if (incompleteFamilies.length > 0 && !(expected && byId)) {
        return warn(`Could not look up ${reference}`)
      }
      const exact = byId ?? dependency
      if (exact) {
        return open(exact)
      }
      const named = [...dependencies, ...found].filter((item) => item.name === targetName)
      const unique = new Map(named.map((item) => [`${item.udoType}:${item.omwObjectName}`, item]))
      const [match] = unique.values()
      if (unique.size === 1 && match) {
        open(match)
      } else {
        warn(unique.size ? `${reference} is ambiguous` : `${reference} not found`)
      }
    },
  )
}

/** The JD Edwards objects a document touches. A workflow changes its own process, which no table or form names. */
export function documentFootprint(
  doc: WorkbenchDoc,
  dependencies: readonly UdoDependencyRef[],
  deployment: Parameters<typeof extractJdeFootprint>[2],
): readonly JdeObjectTouchpoint[] {
  const envelope = toLifecycleEnvelope(doc)
  const footprint = extractJdeFootprint(envelope, dependencies, deployment)
  const process =
    doc.family === 'workflow' ? readWorkflowEditorModel(envelope.rawSnapshot).processName : ''
  const own = { kind: 'workflow', access: 'write', evidence: 'observed' } as const
  return process.trim() === ''
    ? footprint
    : [{ ...own, objectId: process.trim(), sources: [envelope.name] }, ...footprint]
}

export function describeTouchpoint({ kind, objectId }: JdeObjectTouchpoint): string {
  return kind === 'bsfn'
    ? `Business function ${objectId} is`
    : `${objectId} is a ${kind} touchpoint`
}

export async function inspectJdeTouchpoint(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  tp: JdeObjectTouchpoint,
  onRender: () => void,
): Promise<void> {
  const peekSeq = st.schemaPeekLoad.begin()
  const peekTicket = captureDocumentTicket(st)
  const isPeekCurrent = () =>
    isDocumentTicketCurrent(st, peekTicket) && st.schemaPeekLoad.isCurrent(peekSeq)
  dispatchChrome(st, { type: 'SELECT_TAB', tab: 'impact' })
  st.schemaPeek = { objectId: tp.objectId, kind: tp.kind, loading: true }
  onRender()
  try {
    if (tp.kind === 'table' || tp.kind === 'view') {
      const columns = await st.cache.load(`schema:table:${tp.objectId}`, () =>
        client.getTableOrViewSchema(tp.objectId),
      )
      if (!isPeekCurrent()) {
        return
      }
      st.schemaPeek = {
        objectId: tp.objectId,
        kind: tp.kind,
        loading: false,
        columns,
        error:
          columns.length === 0
            ? `No column schema returned for ${tp.objectId} in the current Studio session.`
            : undefined,
      }
    } else if (tp.kind === 'application') {
      const forms = await st.cache.load(`schema:app:${tp.objectId}`, () =>
        client.getApplicationForms(tp.objectId),
      )
      if (!isPeekCurrent()) {
        return
      }
      st.schemaPeek = {
        objectId: tp.objectId,
        kind: tp.kind,
        loading: false,
        forms,
        error:
          forms.length === 0
            ? `No form metadata returned for ${tp.objectId} in the current Studio session.`
            : undefined,
      }
    } else {
      st.schemaPeek = {
        objectId: tp.objectId,
        kind: tp.kind,
        loading: false,
        error: `${describeTouchpoint(tp)} referenced by: ${tp.sources.join(', ')}.`,
      }
    }
  } catch (caught: unknown) {
    if (!isPeekCurrent()) {
      return
    }
    st.schemaPeek = {
      objectId: tp.objectId,
      kind: tp.kind,
      loading: false,
      error: caught instanceof Error ? caught.message : String(caught),
    }
  } finally {
    if (isPeekCurrent()) {
      onRender()
    }
  }
}

function formatShortToolsVersion(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined
  }
  return raw.replace(/\s*\([^)]*\)\s*$/, '').trim() || raw
}

function renderCatalogFacets(
  st: StudioWorkbenchState,
  faceted: ReturnType<typeof filterCatalogFaceted>,
  onRender: () => void,
): RemixNode {
  const lifecycleTabs = (
    [
      ['all', `All (${faceted.lifecycleCounts.all})`, faceted.lifecycleCounts.all],
      ['shared', `Shared (${faceted.lifecycleCounts.shared})`, faceted.lifecycleCounts.shared],
      [
        'reserved',
        `Reserved (${faceted.lifecycleCounts.reserved})`,
        faceted.lifecycleCounts.reserved,
      ],
      ['draft', `Draft (${faceted.lifecycleCounts.draft})`, faceted.lifecycleCounts.draft],
    ] as const
  ).filter(([key, , count]) => {
    if (key === 'all' || st.lifecycleFilter === key) {
      return true
    }
    if (key === 'shared' && count === faceted.lifecycleCounts.all) {
      return false
    }
    return count > 0
  })
  return (
    <>
      {lifecycleTabs.length > 1 ? (
        <div mix={facetRow} role="group" aria-label="Filter by lifecycle">
          {lifecycleTabs.map(([key, label]) => (
            <ToggleButton
              key={key}
              variant="chip"
              size="xs"
              pressed={st.lifecycleFilter === key}
              onToggle={() => {
                st.lifecycleFilter = key
                onRender()
              }}
            >
              {label}
            </ToggleButton>
          ))}
        </div>
      ) : null}
      {renderProductCodeFilter(st, faceted.productCodes, onRender)}
    </>
  )
}

const SYSTEM_CODE_NAMES: Readonly<Record<string, string>> = {
  '00': 'Foundation',
  '01': 'Address Book',
  '03B': 'Accounts Receivable',
  '04': 'Accounts Payable',
  '09': 'General Accounting',
  '31': 'Shop Floor Management',
  '41': 'Inventory Management',
  '42': 'Sales Order Management',
  '43': 'Procurement',
  '55': 'Custom Objects',
}

function systemCodeTitle(code: string): string {
  const name = SYSTEM_CODE_NAMES[code]
  return name ? `System ${code} — ${name}` : `System ${code}`
}

/** "41 Inventory": the code with its short system name, so a chip reads without its tooltip. */
function systemCodeChipLabel(code: string): string {
  const name = SYSTEM_CODE_NAMES[code]
  return name ? `${code} ${name.replace(/ Management$/, '')}` : `Sys ${code}`
}

function renderProductCodeFilter(
  st: StudioWorkbenchState,
  productCodes: readonly string[],
  onRender: () => void,
): RemixNode {
  if (productCodes.length <= 1) {
    return null
  }
  if (productCodes.length > 4) {
    return (
      <Select
        ariaLabel="Filter by JDE product code"
        size="xs"
        value={st.productFilter}
        title={st.productFilter === 'all' ? undefined : systemCodeTitle(st.productFilter)}
        options={[
          { value: 'all', label: `All system codes (${productCodes.length})` },
          ...productCodes.map((code) => ({
            value: code,
            label: SYSTEM_CODE_NAMES[code]
              ? `Sys ${code} — ${SYSTEM_CODE_NAMES[code]}`
              : `Sys ${code}`,
          })),
        ]}
        onChange={(nextVal) => {
          st.productFilter = nextVal
          onRender()
        }}
      />
    )
  }
  return (
    <div mix={facetRow} role="group" aria-label="Filter by JDE product code">
      <ToggleButton
        variant="chip"
        size="xs"
        pressed={st.productFilter === 'all'}
        onToggle={() => {
          st.productFilter = 'all'
          onRender()
        }}
      >
        All Sys
      </ToggleButton>
      {productCodes.map((code) => (
        <ToggleButton
          key={code}
          variant="chip"
          size="xs"
          title={systemCodeTitle(code)}
          pressed={st.productFilter === code}
          onToggle={() => {
            st.productFilter = code
            onRender()
          }}
        >
          {systemCodeChipLabel(code)}
        </ToggleButton>
      ))}
    </div>
  )
}

export function starterMetaForFamily(componentId: StudioComponentId): Record<string, unknown> {
  if (componentId === 'data_request') {
    return { name: '', targetName: '', targetType: 'table', actionType: 'select' }
  }
  if (componentId === 'form_request') {
    return { name: '', application: '', formName: '', version: 'ZJDE0001', formActions: [] }
  }
  if (componentId === 'rule') {
    return { name: '', conditions: [] }
  }
  return { name: '' }
}

export function createBlankNewUdo(
  componentId: StudioComponentId,
): UdoCatalogItem & StudioSingleUdoResponse {
  if (componentId === 'orchestration') {
    return NEW_SERVICE
  }
  const descriptor = STUDIO_COMPONENTS.find((c) => c.id === componentId)
  const udoType = descriptor?.udoType ?? 'SREQ'
  const udoSubtype = descriptor?.udoSubtype
  return {
    metaData: starterMetaForFamily(componentId),
    rawEnvelope: {},
    componentId,
    udoType,
    ...(udoSubtype !== undefined ? { udoSubtype } : {}),
    omwObjectName: '',
    lifecycle: 'personal',
    name: '',
    description: '',
    productCode: '55',
    group: '',
  }
}

export function canCreateService(
  st: StudioWorkbenchState,
  client: StudioReadClient,
  writer: StudioWriteClient,
) {
  if (NON_CREATABLE_FAMILIES.has(st.componentId)) {
    return false
  }
  const expectedType = STUDIO_COMPONENTS.find((c) => c.id === st.componentId)?.udoType ?? 'ORCH'
  return (
    client.mode === 'live' &&
    writer.canWriteInEnvironment &&
    isWriteAllowedEnvironment(client.environment) &&
    client.environment.trim().toUpperCase() === writer.environment.trim().toUpperCase() &&
    st.securityState === 'ready' &&
    st.security?.udoType === expectedType &&
    st.security.objectTypeEnabled &&
    st.security.createAuthority
  )
}

export function canSaveNew({ st, client, writeClient, doc }: DocumentActionOptions) {
  return (
    !st.creating &&
    isBlankNewUdo(st.currentCatalogItem) &&
    st.doc === doc &&
    doc.server.omwObjectName === '' &&
    workbenchDocumentIdentity(doc).name.trim() !== '' &&
    canCreateService(st, client, writeClient)
  )
}

export function buildNewServiceSaveArgs(
  doc: WorkbenchDoc,
  name: string,
  snapshot: Readonly<Record<string, unknown>>,
): readonly unknown[] {
  const udoType = doc.server.udoType
  if (doc.family === 'orchestration') {
    return [udoType, { ...viewOrchestrationDraft(doc), name, rawSnapshot: snapshot }]
  }
  const draft = {
    omwObjectName: '',
    name,
    description: workbenchDocumentIdentity(doc).description,
    productCode: doc.server.productCode || '55',
    lifecycle: 'personal' as const,
    inputs: [],
    outputs: [],
    steps: [],
    sourceFingerprint: doc.baseFingerprint,
    rawSnapshot: snapshot,
  }
  return [udoType, draft, { metaData: snapshot }]
}

export async function saveNewService(options: DocumentActionOptions) {
  const { st, client, writeClient: writer, onRender, doc } = options
  if (!canSaveNew(options)) {
    return
  }
  const toolsErr = validateNewServiceSaveToolsEvidence(client.mode, doc)
  if (toolsErr !== undefined) {
    st.notice = { tone: 'warning', ...toolsErr }
    onRender()
    return
  }
  const name = workbenchDocumentIdentity(doc).name.trim()
  const ticket = captureDocumentTicket(st)
  const snapshot = { ...currentWireSnapshot(doc), name }
  const udoType = doc.server.udoType
  const saveArgs = buildNewServiceSaveArgs(doc, name, snapshot)
  const kind = 'studioLifecycleWrite'
  const environment = writer.environment
  const { endpoint, username } = client
  st.creating = true
  onRender()
  try {
    const existingUnresolved = await findUnresolvedNewServiceTargetId(client, environment)
    if (existingUnresolved !== undefined) {
      if (isDocumentTicketCurrent(st, ticket)) {
        adoptPendingBlankClaim(st, client, environment, existingUnresolved)
      }
      return
    }
    const targetId = newServiceClaimTargetId(st, client, environment)
    // One stable blank-creation scope per connection/family; draft identity stays in the intent payload.
    const out = await runStudioDurableIntent({
      scopeKey: studioBlankCreationScopeKey({ endpoint, environment, username, udoType }),
      releaseOnTerminal: true,
      admit: () => isDocumentTicketCurrent(st, ticket) && canCreateService(st, client, writer),
      intent: {
        kind,
        action: 'save',
        environment,
        udoType,
        omwObjectName: targetId,
        draftFingerprint: lifecycleDraftFingerprint(doc),
      },
      transports: {
        studioLifecycle: {
          client: writer,
          args: saveArgs,
          isNotSent: (e) => e instanceof StudioConflictError,
        },
      },
    })
    if (!isDocumentTicketCurrent(st, ticket) || st.doc?.family !== doc.family) {
      return
    }
    assert(out.kind === kind, 'Expected a lifecycle save result')
    const result = out.result as StudioWriteResult
    const { omwObjectName, lifecycle } = result
    assert(omwObjectName.trim() !== '', 'JD Edwards did not return an object ID.')
    st.doc = applyWorkbenchSaveReply(
      { ...st.doc, server: { ...st.doc.server, omwObjectName } },
      {
        snapshot,
        lifecycle,
        fingerprint: result.newFingerprint,
        baseFingerprint: doc.baseFingerprint,
        submittedPatches: activeWorkbenchPatches(doc),
      },
    )
    const baseItem = st.currentCatalogItem ?? createBlankNewUdo(doc.family)
    st.currentCatalogItem = { ...baseItem, name, lifecycle, omwObjectName }
    st.newServiceDraftId = undefined
    writePersistedNewServiceDraftId(client, environment, undefined)
    st.selectedOmwId = omwObjectName
    st.notice = { tone: 'success', headline: 'Service saved to JD Edwards', detail: result.message }
    invalidateDeploymentGraph(st)
    st.cache.invalidate(treeKey(doc.family))
    syncCatalogFamilyAfterNavigation(st, client, doc.family, onRender)
  } catch (error) {
    if (isDocumentTicketCurrent(st, ticket)) {
      st.notice = {
        tone: 'warning',
        headline: 'Save not confirmed. Check JD Edwards and review Lifecycle and publishing.',
        detail: errorMessage(error),
      }
    }
  } finally {
    st.creating = false
    if (st.isAlive()) {
      onRender()
    }
  }
}

export function renderCatalogSidebar(options: {
  readonly writeClient: StudioWriteClient
  readonly st: StudioWorkbenchState
  readonly client: StudioReadClient
  readonly onRender: () => void
}): RemixNode {
  const { st, client, onRender } = options
  const faceted = filterCatalogFaceted(st.items, {
    search: st.search,
    lifecycle: st.lifecycleFilter,
    productCode: st.productFilter,
  })
  const shortTools = formatShortToolsVersion(st.versionInfo?.version)
  return (
    <aside id="orch-catalog-sidebar" mix={sidebar} aria-label="JDE UDO Catalog">
      <div mix={sidebarTopControls}>
        <div mix={sidebarHeader}>
          {isNarrow(st) ? null : <span mix={railSectionTitle}>Catalog</span>}
          {canCreateService(st, client, options.writeClient) ? (
            <Button
              size="sm"
              disabled={st.loadingCatalog || st.creating || isBlankNewUdo(st.currentCatalogItem)}
              onPress={() =>
                void loadSelectedUdo(st, client, createBlankNewUdo(st.componentId), onRender)
              }
            >
              + New
            </Button>
          ) : null}
          <span mix={railStatusMeta}>
            {client.mode === 'live' ? `Live · ${client.environment}` : 'Sandbox'}
            {shortTools ? ` · ${shortTools}` : ''}
          </span>
        </div>
        <div mix={familyPickerRow}>
          <Select
            id="orch-component-type"
            ariaLabel="Component family"
            size="sm"
            value={st.componentId}
            options={STUDIO_COMPONENTS.map((c) => ({
              value: c.id,
              label: c.id === 'jet_development' ? `${c.label} (inspection only)` : c.label,
            }))}
            onChange={(nextVal) => {
              st.globalSearchMode = false
              st.lifecycleFilter = 'all'
              st.productFilter = 'all'
              st.navTrail = []
              void loadComponentCatalog(st, client, nextVal as StudioComponentId, onRender)
            }}
          />
          <ToggleButton
            variant="toolbar"
            size="sm"
            pressed={st.globalSearchMode}
            title={
              st.globalSearchMode
                ? 'Showing all component types'
                : 'Search across all component types'
            }
            onToggle={(next) => {
              st.globalSearchMode = next
              st.lifecycleFilter = 'all'
              st.productFilter = 'all'
              void loadComponentCatalog(st, client, st.componentId, onRender)
            }}
          >
            {`All ${STUDIO_COMPONENTS.length} component types`}
          </ToggleButton>
        </div>
        <div mix={catalogFilterGroup}>
          <label for="orch-catalog-search" mix={catalogFilterLabel}>
            {`Filter catalog (${faceted.items.length}/${faceted.totalCount})`}
          </label>
          <TextInput
            id="orch-catalog-search"
            type="search"
            size="xs"
            leadingIcon="search"
            value={st.search}
            onChange={(nextVal) => {
              st.search = nextVal
              onRender()
            }}
          />
        </div>
        {renderCatalogFacets(st, faceted, onRender)}
        {st.globalSearchMode && st.globalSearchIncompleteFamilies.length > 0 ? (
          <Banner
            tone="warning"
            headline="Partial catalog coverage"
            guidance={`Could not read all component families: ${st.globalSearchIncompleteFamilies.join(', ')}.`}
          />
        ) : null}
      </div>
      <div mix={catalogList}>{renderCatalogItemsList(st, client, faceted.items, onRender)}</div>
    </aside>
  )
}
