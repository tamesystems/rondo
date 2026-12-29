import { ref, type Handle } from 'remix/component'
import type { CasKv } from '@tamesystems/rondo-stacks/core'
import { requestRender } from '@tamesystems/rondo-ui'

import { resolveLintIssueJump, type LintIssueJumpResult } from './orchestrator-studio-helpers.ts'
import { orchStudioShell, resolveWorkbenchGridStyle } from './orchestrator-studio-styles.ts'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioReadClient } from './studio-client.ts'
import { createOfflineStudioWriteClient, type StudioWriteClient } from './studio-write-client.ts'
import { selectedStepKeyOf } from './workbench-doc.ts'
import {
  canWidenInspector,
  CATALOG_BREAKPOINT,
  hasInspector,
  type GoldenFixtureFile,
  type GoldenFixtureResult,
  type OrchestratorStudioProps,
  type StudioWorkbenchState,
} from './studio-workbench-types.ts'
import {
  commitComponentWirePatches,
  createConnectionScope,
  LIVE_HOST,
  loadComponentCatalog,
  loadStudioCapabilities,
  replaceConnectionScope,
  resolveStudioWriteClient,
  syncFocusedOrchestration,
  type StudioDispatch,
} from './studio-workbench-core.ts'
import { syncScheduler } from './studio-tabs.tsx'
import { renderUnifiedStudioChrome } from './studio-chrome.tsx'
import {
  bindResponsiveInspector,
  bindStudioKeyboardShortcuts,
  inspectorTitle,
  renderAiArchitectOverlay,
  renderCatalogPane,
  renderCenterMainPane,
  renderInspectorAside,
  renderLifecycleOverlay,
  renderLiveRunConfirmModal,
  renderSidePane,
  renderWireDiffDrawer,
} from './studio-inspector-overlays.tsx'

export type {
  GoldenFixtureFile,
  GoldenFixtureResult,
  LintIssueJumpResult,
  OrchestratorStudioProps,
  StudioDispatch,
}
export { commitComponentWirePatches, LIVE_HOST, resolveLintIssueJump }

/** Independent JD Edwards EnterpriseOne Orchestrator Studio Workbench built with Remix 3. */
export function OrchestratorStudio(handle: Handle<OrchestratorStudioProps>) {
  let defaultClient: StudioReadClient | undefined
  let offlineWriteClient: StudioWriteClient | undefined
  let activeDraftCasKv: CasKv | undefined
  let activeSessionId = 0
  let activeState: StudioWorkbenchState | undefined
  let studioRootEl: HTMLElement | undefined
  const liveConnection = () =>
    handle.signal.aborted || handle.props.active === false ? undefined : handle.props.enterpriseOne
  const onRender = () => requestRender(handle)
  handle.queueTask(() => {
    bindResponsiveInspector(handle.signal, () => activeState, onRender)
    bindStudioKeyboardShortcuts(
      handle.signal,
      () => activeState,
      () => studioRootEl,
      () => handle.props.active !== false,
      onRender,
    )
  })

  const getOfflineWriteClient = () => (offlineWriteClient ??= createOfflineStudioWriteClient())
  const ensureClientScope = (
    client: StudioReadClient,
    props: OrchestratorStudioProps,
  ): StudioWorkbenchState => {
    if (activeState?.loadedClient === client && activeDraftCasKv === props.draftCasKv) {
      activeState.draftUserId = props.enterpriseOne?.user.userId || 'local'
      activeState.workObserver = props.workObserver
      return activeState
    }
    activeDraftCasKv = props.draftCasKv
    const sessionId = (activeSessionId += 1)
    const next = replaceConnectionScope(
      activeState,
      createConnectionScope(
        client,
        sessionId,
        (activeState?.docLoadId ?? 0) + 1,
        () => !handle.signal.aborted && activeSessionId === sessionId,
        liveConnection,
        () => handle.props.writePolicy,
        () =>
          client.mode === 'live' && liveConnection() ? handle.props.studioDebugSession : undefined,
        props.draftCasKv,
      ),
      props,
    )
    activeState = next
    const capsSource = props.enterpriseOne
    handle.queueTask(() => {
      if (next.isAlive() && next.sessionId === sessionId) {
        void loadComponentCatalog(next, client, next.componentId, onRender)
        loadStudioCapabilities(next, sessionId, capsSource, onRender)
      }
    })
    return next
  }

  return () => {
    const props = handle.props
    const client = props.studioClient ?? (defaultClient ??= createOfflineStudioClient())
    const writeClient = resolveStudioWriteClient(
      client,
      props.studioWriteClient,
      getOfflineWriteClient,
    )
    const st = ensureClientScope(client, props)
    syncFocusedOrchestration(
      st,
      client,
      props.focusOrchestrationName,
      (fn) => handle.queueTask(fn),
      onRender,
    )
    const doc = st.doc
    syncScheduler(st, props.active !== false, onRender)
    const hideInspectorForTab = !hasInspector(st)
    const inspectorHidden = st.inspectorCollapsed || hideInspectorForTab
    const effectiveInspectorWide =
      st.inspectorWide && canWidenInspector(st.viewportWidth, st.catalogCollapsed)
    const wireDocked =
      st.wireMapperOpen &&
      st.viewportWidth >= CATALOG_BREAKPOINT &&
      doc?.family === 'orchestration' &&
      selectedStepKeyOf(doc.selection) !== undefined
    const catalog = { st, client, writeClient, onRender }
    const gridStyle = resolveWorkbenchGridStyle(
      st.catalogCollapsed,
      inspectorHidden,
      effectiveInspectorWide,
      wireDocked,
    )

    return (
      <section
        mix={[
          orchStudioShell,
          ref((el: HTMLElement) => {
            studioRootEl = el
          }),
        ]}
        aria-label="JDE Orchestrator Studio"
      >
        {renderUnifiedStudioChrome({ st, client, writeClient, doc, props, onRender })}

        <div mix={gridStyle}>
          {renderCatalogPane(catalog)}

          {renderCenterMainPane({ st, client, writeClient, doc, props, onRender })}

          {!hideInspectorForTab && !st.inspectorCollapsed
            ? renderSidePane(
                st,
                inspectorTitle(doc),
                renderInspectorAside(st, client, doc, writeClient, onRender),
                () => {
                  st.inspectorCollapsed = true
                  onRender()
                },
              )
            : null}
        </div>

        {renderLifecycleOverlay({
          st,
          doc,
          client,
          writeClient,
          props,
          onRender,
        })}
        {renderAiArchitectOverlay(st, client, onRender)}
        {renderWireDiffDrawer(st, onRender)}
        {renderLiveRunConfirmModal({
          st,
          doc,
          client,
          enterpriseOne: props.enterpriseOne,
          onRender,
        })}
      </section>
    )
  }
}
