import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import {
  assertNever,
  connectHost,
  createHttpOrchestrationClient,
  findHost,
  wrapOrchestrationClient,
  type AiCopilotProvider,
  type DiscoveredOrchestration,
  type EnterpriseOne,
  type StackTrustManifest,
} from '@tamesystems/rondo-host'
import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  OrchestratorStudio,
  probeStudioGatewayStatus,
  type OrchestrationDocument,
  type OrchestratorStudioProps,
  type StudioGatewayStatusInfo,
  type StudioReadClient,
  type StudioReadSession,
  type StudioTab,
  type StudioWriteClient,
} from '@tamesystems/rondo-orchestrator'
import { BAKED_PAGE_META_NAME, bakeCurrentPageStackZip } from '@tamesystems/rondo-packager/browser'
import {
  applyGeneratedCardToSpec,
  collectBlocksInTree,
  collectSpecReferencedRoles,
  CORE_JDE_ORCHESTRATION_CONTRACTS,
  createMemoryTagBridge,
  createUniqueId,
  generateCardFromOrchestration,
  hasLintErrors,
  lintStackSpecForPublish,
  lintStackSpecForPublishAsync,
  loadJdeUserEntitlements,
  parseStackSpec,
  resolveStackTargets,
  SAMPLE_STACKS,
  seedTagSnapshotFromSpec,
  STACK_TARGET_DESCRIPTORS,
  StackRenderer,
  type HostOperatingContext,
  type LintFinding,
  type MemoryTagBridge,
  type StackSelection,
  type StackSpec,
  type StackViewport,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  card,
  color,
  darkThemeScope,
  darkTokens,
  elevation,
  Icon,
  ModalDialog,
  nextThemeMode,
  observeResize,
  PageHeader,
  PageShell,
  readSavedTheme,
  requestRender,
  saveTheme,
  SegmentedControl,
  Select,
  StateScreen,
  StatusBadge,
  TextField,
  TextInput,
  Tooltip,
  type IconName,
  type ThemeMode,
  type Tone,
  typeScale,
  zIndex,
} from '@tamesystems/rondo-ui'

import {
  buildDevGatewayStudioClients,
  buildDirectStudioClients,
  isSameDirectConnectionScope,
  shouldHandleDirectConnectionExpiry,
} from './studio-auth.ts'

export { isSameDirectConnectionScope, shouldHandleDirectConnectionExpiry }
import { buildVersion, config } from './app-config.ts'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import {
  isWorkbenchOverlay,
  openWorkbenchOverlay,
  toggleWorkbenchOverlay,
  WORKBENCH_OVERLAY_NONE,
  type WorkbenchActiveOverlay,
} from './workbench-overlay.ts'
import { computeStateDiff, type StateDiffEntry } from './causal-debug.ts'
import { DirectAisConnectModal, type DirectAisConnection } from './DirectAisConnectModal.tsx'
import { DiscoverPanel } from './DiscoverPanel.tsx'
import { JdeSetupHealthModal } from './JdeSetupHealthModal.tsx'
import { PromotionWizardModal } from './PromotionWizardModal.tsx'
import { loadPublishedStackForRemix } from './remix-loader.ts'
import { readBootTrustManifest } from './signing-pins.ts'
import {
  clearDraftCatalog,
  duplicateStackSpec,
  loadDraftCatalog,
  parseImportedStackJson,
  saveDraftCatalog,
} from './draft-storage.ts'
import { ExportHandoffModal, type ExportHandoffResult } from './ExportHandoffModal.tsx'
import { renderIgnitionSimBar } from './IgnitionSimBar.tsx'
import { buildLotQaDispositionStack } from './lighthouse-wave3-templates.ts'
import {
  defaultSimulatorConfig,
  hasSimulatorIdentityOverride,
  resolveSimulatedMode,
  RunSimulatorBar,
  wrapSimulatedEnterpriseOne,
  type SimulatedNetworkMode,
  type SimulatorCallTrace,
  type SimulatorConfig,
} from './RunSimulatorBar.tsx'
import { SpecEditorPanel } from './SpecEditorPanel.tsx'
import { ImportStackModal } from './studio/ImportStackModal.tsx'
import type { StackLifecycleActions } from './studio/InspectorParts.tsx'
import {
  VisualStudio,
  type CanvasViewportMode,
  type StudioInitialPanel,
} from './studio/VisualStudio.tsx'

export type WorkbenchMode = 'run' | 'design' | 'json' | 'orchestrator'
export type StagePreviewMode = 'desktop' | 'cafeone' | 'handheld' | 'ignition'

export interface StacksWorkbenchAppProps {
  readonly enterpriseOne?: EnterpriseOne | undefined
  readonly bakedSpec?: StackSpec | undefined
  /** Boot straight into the built-in offline EnterpriseOne sandbox when not embedded in JAS. */
  readonly defaultOfflineSandbox?: boolean | undefined
  /** Optional custom header (e.g. unified marketing/docs/studio site nav). */
  readonly header?: RemixNode | undefined
  /** Optional controlled Redwood theme mode synced with a parent shell. */
  readonly theme?: ThemeMode | undefined
  readonly onToggleTheme?: (() => void) | undefined
  readonly initialMode?: WorkbenchMode | undefined
  readonly initialPreview?: StagePreviewMode | undefined
  readonly initialStackId?: string | undefined
  readonly onModeChange?: ((mode: WorkbenchMode) => void) | undefined
}

const MODES: readonly (readonly [WorkbenchMode, string, IconName])[] = [
  ['orchestrator', 'Orchestrations', 'sparkles'],
  ['run', 'Run', 'play'],
  ['design', 'Design', 'layout'],
  ['json', 'JSON', 'code'],
]

interface ResolvedConnection {
  readonly enterpriseOne?: EnterpriseOne | undefined
  readonly isOfflineMock: boolean
  readonly isDevProxy?: boolean | undefined
  readonly error?: string | undefined
}

interface ExportNotice {
  readonly tone: Tone
  readonly headline: string
  readonly guidance: string
}

type BakedStackBoot =
  | { readonly kind: 'unbaked' }
  | { readonly kind: 'ready'; readonly spec: StackSpec }
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid'; readonly detail: string }

const EXECUTABLE_SCRIPT_TYPES: ReadonlySet<string> = new Set([
  '',
  'text/javascript',
  'application/javascript',
  'module',
])

function isBakedStackScriptElement(script: HTMLScriptElement): boolean {
  const type = script.getAttribute('type')?.trim().toLowerCase() ?? ''
  if (!EXECUTABLE_SCRIPT_TYPES.has(type)) {
    return false
  }
  const src = script.getAttribute('src')?.trim() ?? ''
  return /^(?:\.\/)?stack\.js(?:[?#].*)?$/.test(src)
}

function hasBakedDeploymentIntent(): boolean {
  if (typeof document === 'undefined') {
    return false
  }
  const metas = [
    ...document.querySelectorAll<HTMLMetaElement>(`meta[name="${BAKED_PAGE_META_NAME}"]`),
  ]
  if (metas.some((meta) => meta.getAttribute('content')?.trim() === '1')) {
    return true
  }
  const scripts = [...document.querySelectorAll<HTMLScriptElement>('script[src]')]
  return scripts.some(isBakedStackScriptElement)
}

function readBakedStack(): BakedStackBoot {
  const raw = globalThis.__E1_BAKED_STACK__
  if (raw === undefined) {
    return hasBakedDeploymentIntent() ? { kind: 'missing' } : { kind: 'unbaked' }
  }
  const parsed = parseStackSpec(raw)
  if (parsed.ok) {
    return { kind: 'ready', spec: parsed.spec }
  }
  const detail = parsed.errors
    .map((err) => err.trim())
    .filter((err) => err !== '')
    .join('; ')
    .replaceAll(/\s+/g, ' ')
  return {
    kind: 'invalid',
    detail: detail !== '' ? detail : 'The embedded stack specification did not pass validation.',
  }
}

function connectEnterpriseOne(): {
  enterpriseOne?: EnterpriseOne | undefined
  isOfflineMock: boolean
  isDevProxy?: boolean | undefined
} {
  const host = findHost()
  if (host !== undefined) {
    return { enterpriseOne: connectHost(host), isOfflineMock: false }
  }
  if (import.meta.env.DEV) {
    if (config.aisProxyPath !== undefined) {
      return {
        enterpriseOne: {
          client: createHttpOrchestrationClient(config.aisProxyPath),
          targetIdentity: new URL(config.aisProxyPath, window.location.origin).origin,
          user: { userId: config.devUserId ?? 'DEV_PROXY_USER', environment: 'Live AIS' },
        },
        isOfflineMock: false,
        isDevProxy: true,
      }
    }
    return { enterpriseOne: createOfflineEnterpriseOne(config.devUserId), isOfflineMock: true }
  }
  return { enterpriseOne: undefined, isOfflineMock: false }
}

function tryConnectEnterpriseOne(): ResolvedConnection {
  try {
    const connection = connectEnterpriseOne()
    if (connection.enterpriseOne === undefined) {
      return {
        isOfflineMock: false,
        error:
          'Open Rondo Studio from JD Edwards EnterpriseOne, connect to a live AIS server, or launch the offline sandbox.',
      }
    }
    return connection
  } catch (caught: unknown) {
    return {
      isOfflineMock: false,
      error: caught instanceof Error ? caught.message : String(caught),
    }
  }
}

function triggerDownload(filename: string, bytes: Uint8Array, mimeType: string): void {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const url = URL.createObjectURL(new Blob([copy], { type: mimeType }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

function renderUnavailable(title: string, message: string): RemixNode {
  return (
    <StateScreen
      icon="alert"
      tone="warning"
      title={`Open ${title} from JD Edwards`}
      message={message}
      actions={
        <Button variant="primary" onPress={() => window.location.reload()}>
          <Icon name="rotate" />
          Reload
        </Button>
      }
    />
  )
}

function renderStandaloneConnectScreen(options: {
  readonly message: string
  readonly onConnectAis: () => void
  readonly onStartOffline: () => void
}): RemixNode {
  return (
    <StateScreen
      tone="neutral"
      icon="layout"
      title="Rondo Studio (Standalone)"
      message={options.message}
      actions={
        <div mix={createActions}>
          <Button variant="primary" onPress={options.onConnectAis}>
            <Icon name="external" size={14} />
            Connect to JD Edwards AIS
          </Button>
          <Button variant="secondary" onPress={options.onStartOffline}>
            Open Offline Sandbox
          </Button>
        </div>
      }
    />
  )
}

function normalizeUrlSearch(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) {
    return undefined
  }
  return trimmed.startsWith('?') ? trimmed : `?${trimmed}`
}

function renderCafeOnePreviewBanner(
  cafeOnePreview: boolean,
  normalizedUrlSearch: string | undefined,
  onExit: () => void,
): RemixNode {
  if (!cafeOnePreview) {
    return null
  }
  return (
    <div mix={cafeOneBar}>
      <span mix={cafeOneBarText}>
        <Icon name="external" size={14} color={color.brand} />
        <strong>CaféOne embedded preview (640px)</strong>
        <code mix={cafeOneBarCode}>{normalizedUrlSearch ?? '?embed=1'}</code>
      </span>
      <Button size="sm" variant="ghost" onPress={onExit}>
        Exit CaféOne preview
      </Button>
    </div>
  )
}

function stackHasScanField(spec: StackSpec): boolean {
  return spec.cards.some((card) =>
    collectBlocksInTree(card.blocks).some(
      (block) => block.kind === 'form' && block.fields.some((f) => f.kind === 'scan'),
    ),
  )
}

/** The Activity button the handheld app hands to Studio, tied to the renderer that reported it. */
interface HandheldActivity {
  readonly rendererKey: string
  readonly count: number
  readonly open: () => void
}

function runRendererKey(spec: StackSpec, isOfflineMock: boolean): string {
  return `${spec.meta.id}:${isOfflineMock ? 'offline' : 'live'}`
}

const HANDHELD_OFFLINE_NOTE =
  'Device is offline — this write queues locally and will not be sent to JD Edwards until you reconnect.'

function renderHandheldSimBar(options: {
  readonly scanDraft: string
  readonly radioDrop: boolean
  readonly offlineQueue: boolean
  readonly queuedWrites: number
  readonly targetEnabled: boolean
  readonly hasScanField: boolean
  readonly clippedPx: number
  readonly activity: HandheldActivity | undefined
  readonly onAddScanField: () => void
  readonly onEnableTarget: () => void
  readonly onScanDraftChange: (value: string) => void
  readonly onSimulateScan: (value: string) => void
  readonly onToggleRadioDrop: () => void
  readonly onToggleOfflineQueue: () => void
  readonly onFlushQueued: () => void
  readonly onExit: () => void
}): RemixNode {
  const presets = ['LOC-A01', 'LOT-2601', 'ITEM-4012', '3034257BF4000001', 'ST,GS,+00142.50 LB']
  const showHardwareTools = options.targetEnabled || options.hasScanField
  return (
    <aside mix={handheldSidePanel} aria-label="Android handheld simulator controls">
      <div mix={handheldBarTop}>
        <strong mix={handheldPanelTitle}>Android Handheld Simulator</strong>
        <Button size="sm" variant="ghost" onPress={options.onExit}>
          Exit preview
        </Button>
      </div>
      <span mix={targetBadgeText}>360×640 Zebra / Honeywell · Scaled 90%</span>
      {options.clippedPx > 0 ? (
        <StatusBadge
          icon="alert"
          tone="warning"
          label={`${options.clippedPx}px clipped at 360px wide`}
        />
      ) : null}
      {!options.targetEnabled ? (
        <div mix={previewTargetWarnBox}>
          <StatusBadge icon="alert" tone="warning" label="Preview only · target not enabled" />
          <Button size="sm" variant="primary" onPress={options.onEnableTarget}>
            Enable Android Handheld
          </Button>
        </div>
      ) : null}
      {options.hasScanField ? (
        <>
          <div mix={handheldScanStack}>
            <TextInput
              type="text"
              size="sm"
              monospace
              ariaLabel="Simulated barcode value"
              placeholder="Barcode value (e.g. LOC-A01)"
              value={options.scanDraft}
              onChange={(nextVal) => options.onScanDraftChange(nextVal)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && options.scanDraft.trim() !== '') {
                  event.preventDefault()
                  options.onSimulateScan(options.scanDraft)
                }
              }}
            />
            <Button
              size="sm"
              variant="primary"
              disabled={options.scanDraft.trim() === ''}
              onPress={() => options.onSimulateScan(options.scanDraft)}
            >
              Simulate Scan
            </Button>
          </div>
          <div mix={handheldPresetGrid}>
            {presets.map((sample) => (
              <Button
                key={sample}
                size="sm"
                variant="ghost"
                onPress={() => options.onSimulateScan(sample)}
              >
                {sample}
              </Button>
            ))}
          </div>
        </>
      ) : (
        <div mix={handheldNoScanRow}>
          <span mix={targetBadgeText}>{'No scan field yet — '}</span>
          <Button size="sm" variant="secondary" onPress={options.onAddScanField}>
            Add scan field
          </Button>
        </div>
      )}
      {showHardwareTools ? (
        <div mix={handheldFaultCol}>
          <Button
            size="sm"
            variant={options.offlineQueue ? 'primary' : 'secondary'}
            onPress={options.onToggleOfflineQueue}
          >
            {options.offlineQueue ? 'Offline Queue Active' : 'Simulate Offline Queue'}
          </Button>
          {options.queuedWrites > 0 ? (
            <Button size="sm" variant="secondary" onPress={options.onFlushQueued}>
              {`Flush queued (${options.queuedWrites})`}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant={options.radioDrop ? 'danger' : 'secondary'}
            onPress={options.onToggleRadioDrop}
          >
            {options.radioDrop ? 'Wi-Fi Drop Active (Unconfirmed)' : 'Simulate Wi-Fi Drop'}
          </Button>
        </div>
      ) : (
        <p mix={targetBadgeText}>
          Enable Android Handheld to test barcode scans, offline outbox queuing, and Wi-Fi drops.
        </p>
      )}
      {options.activity !== undefined ? (
        <Button size="sm" variant="secondary" onPress={options.activity.open}>
          <Icon name="activity" size={14} />
          {`Activity (${options.activity.count})`}
        </Button>
      ) : null}
      <span mix={targetBadgeText}>Labels print after JDE confirms (ZPL :9100)</span>
    </aside>
  )
}

interface ActiveViewOptions {
  readonly creating: boolean
  readonly mode: WorkbenchMode
  readonly orchestratorMounted: boolean
  readonly runMounted: boolean
  readonly catalog: readonly StackSpec[]
  readonly catalogIds: readonly string[]
  readonly activeStack: StackSpec | undefined
  readonly e1: EnterpriseOne
  readonly isOfflineMock: boolean
  readonly directAisConnected: boolean
  readonly studioClient: StudioReadClient
  readonly studioWriteClient: StudioWriteClient
  readonly studioDebugSession: StudioReadSession | undefined
  readonly simulator: SimulatorConfig
  readonly traces: readonly SimulatorCallTrace[]
  readonly liveState: Readonly<Record<string, unknown>> | undefined
  readonly stateDiffs: readonly StateDiffEntry[]
  readonly stateOverrideCommand?:
    | { readonly seq: number; readonly key: string; readonly value: unknown }
    | undefined
  readonly activeRunCardId: string | undefined
  readonly onOverrideStateKey: (key: string, value: string) => void
  readonly pendingDesignSelection?: StackSelection | undefined
  readonly initialDesignCardId?: string | undefined
  readonly initialDesignViewport?: CanvasViewportMode | undefined
  readonly initialDesignPanel?: StudioInitialPanel | undefined
  readonly initialDesignFocusMode?: boolean | undefined
  readonly missingStackId?: string | undefined
  readonly remixBusy?: boolean | undefined
  readonly remixError?: string | undefined
  readonly onRemixFromJde?: (() => void) | undefined
  readonly onDismissMissingStack?: (() => void) | undefined
  readonly onStartCreateFromMissing?: (() => void) | undefined
  readonly onOpenImportFromMissing?: (() => void) | undefined
  readonly inspectMode: boolean
  readonly previewMode: StagePreviewMode
  readonly ignitionTagBridge: MemoryTagBridge
  readonly ignitionGatewayConnected: boolean
  readonly ignitionPerspectiveDark: boolean
  readonly ignitionReauthOpen: boolean
  readonly handheldOfflineQueue: boolean
  readonly handheldQueuedWrites: number
  readonly handheldClippedPx: number
  readonly handheldActivity: HandheldActivity | undefined
  readonly simScanDraft: string
  readonly simulatedScan?: { readonly seq: number; readonly value: string } | undefined
  readonly onOpenStackInDesign: (stackId: string) => void
  readonly orchestratorStacks: readonly StackSpec[]
  readonly initialOrchestratorTab?: StudioTab | undefined
  readonly onOpenInOrchestrator?: ((orchName: string) => void) | undefined
  readonly focusOrchestrationName?: string | undefined
  readonly returnStackTitle?: string | undefined
  readonly onReturnToStack?: (() => void) | undefined
  readonly onCreateStackFromOrchestration: (doc: OrchestrationDocument) => void
  readonly onCaptureGoldenFixture: NonNullable<OrchestratorStudioProps['onCaptureGoldenFixture']>
  readonly onSetPreviewMode: (mode: StagePreviewMode) => void
  readonly onToggleIgnitionGateway: () => void
  readonly onToggleIgnitionDark: () => void
  readonly onToggleIgnitionReauth: () => void
  readonly onToggleHandheldOfflineQueue: () => void
  readonly onQueueHandheldWrite: () => void
  readonly onFlushHandheldQueue: () => void
  readonly onHandheldClippedPx: (px: number) => void
  readonly onHandheldActivity: (activity: HandheldActivity) => void
  readonly onAddHandheldScanField: () => void
  readonly onResetIgnitionTags: () => void
  readonly onAddSampleIgnitionTags: () => void
  readonly onEnableTarget: (target: 'e1' | 'android' | 'ignition') => void
  readonly onSimScanDraftChange: (value: string) => void
  readonly onSimulateScan: (value: string) => void
  readonly onToggleInspectMode: () => void
  readonly onConnectAis: () => void
  readonly onInspectTarget: (selection: StackSelection) => void
  readonly onFixBindingInDesign: (bindingKey: string) => void
  readonly onLiveStateChange: (snapshot: {
    readonly cardId: string
    readonly state: Readonly<Record<string, unknown>>
  }) => void
  readonly onRecordTrace: (trace: SimulatorCallTrace) => void
  readonly onClearTraces: () => void
  readonly onSimulatorChange: (next: SimulatorConfig) => void
  readonly onSimulatorReset: () => void
  readonly onCancelCreate: () => void
  readonly onImportJson: (text: string) => void
  readonly onSelectOrInsert: (spec: StackSpec) => void
  readonly onUpdateInPlace: (spec: StackSpec) => void
  readonly stackActions: StackLifecycleActions
}

function resolveStageContainerMix(previewMode: StagePreviewMode) {
  if (previewMode === 'handheld' || previewMode === 'ignition') {
    return handheldStageOuter
  }
  return previewMode === 'cafeone' ? cafeOneStageFrame : undefined
}

function resolveStageViewport(previewMode: StagePreviewMode): StackViewport {
  if (previewMode === 'handheld') {
    return 'handheld'
  }
  return previewMode === 'ignition' ? 'hmi' : 'desktop'
}

function resolveDeviceBezelMix(previewMode: StagePreviewMode) {
  if (previewMode === 'handheld') {
    return handheldDeviceBezel
  }
  return previewMode === 'ignition' ? ignitionDeviceBezel : undefined
}

/** Reports how many px of the handheld screen's content `overflowX: hidden` cuts off. */
function observeClippedWidth(onClippedPx: (px: number) => void) {
  return ref((node: HTMLDivElement, signal) => {
    const measure = () => {
      if (!signal.aborted) {
        onClippedPx(Math.max(0, node.scrollWidth - node.clientWidth))
      }
    }
    const content = new MutationObserver(measure)
    content.observe(node, { subtree: true, childList: true, characterData: true })
    signal.addEventListener('abort', () => content.disconnect(), { once: true })
    observeResize(node, signal, measure)
    measure()
  })
}

function resolveDeviceScreenMix(view: ActiveViewOptions) {
  if (view.previewMode === 'handheld') {
    return [handheldDeviceScreen, observeClippedWidth(view.onHandheldClippedPx)]
  }
  return view.previewMode === 'ignition' ? [ignitionDeviceScreen] : []
}

/** The app description for the Run header, unless the card below it already says the same. */
function resolveRunHeaderDescription(spec: StackSpec, openCardId: string): string | undefined {
  const description = spec.meta.description?.trim()
  const singleCardHasDesc = spec.cards.length === 1 && Boolean(spec.cards[0]?.description?.trim())
  if (!description || singleCardHasDesc) {
    return undefined
  }
  const openCardDesc = spec.cards.find((c) => c.id === openCardId)?.description?.trim()
  return description === openCardDesc ? undefined : description
}

function renderRunStageHeader(
  activeStack: StackSpec,
  openCardId: string,
  previewMode: StagePreviewMode,
  onSetPreviewMode: (mode: StagePreviewMode) => void,
): RemixNode {
  const description = resolveRunHeaderDescription(activeStack, openCardId)
  const activePreview: 'desktop' | 'handheld' | 'ignition' =
    previewMode === 'handheld' || previewMode === 'ignition' ? previewMode : 'desktop'
  return (
    <header mix={stageHeaderRow}>
      <div mix={stageHeader}>
        <h2 mix={stageTitle}>{activeStack.meta.title}</h2>
        {description !== undefined ? <p mix={stageDesc}>{description}</p> : null}
      </div>
      <div mix={viewportSwitchRow}>
        <span mix={targetBadgeText}>Preview</span>
        <SegmentedControl<'desktop' | 'handheld' | 'ignition'>
          ariaLabel="Preview viewport"
          size="xs"
          value={activePreview}
          options={[
            { value: 'desktop', label: 'Classic Page' },
            { value: 'handheld', label: STACK_TARGET_DESCRIPTORS.android.shortLabel },
            { value: 'ignition', label: STACK_TARGET_DESCRIPTORS.ignition.shortLabel },
          ]}
          onChange={(next) => onSetPreviewMode(next)}
        />
      </div>
    </header>
  )
}

function renderDeviceStatusStrip(previewMode: StagePreviewMode, environment: string): RemixNode {
  let banner: string | undefined
  if (previewMode === 'handheld') {
    banner = `${STACK_TARGET_DESCRIPTORS.android.previewFrame?.banner ?? 'ZEBRA / HONEYWELL · 360×640'} · Scaled 90%`
  } else if (previewMode === 'ignition') {
    banner = `${STACK_TARGET_DESCRIPTORS.ignition.previewFrame?.banner ?? 'IGNITION PERSPECTIVE · 1280×800'} · Scaled 68%`
  }
  if (banner === undefined) {
    return null
  }
  return (
    <div mix={handheldDeviceStatus}>
      <span>{banner}</span>
      <span>{environment}</span>
    </div>
  )
}

function renderStagePreviewBars(
  options: ActiveViewOptions,
  activeStack: StackSpec,
  normalizedUrlSearch: string | undefined,
): RemixNode {
  const { previewMode } = options
  const declaredTargets = new Set(resolveStackTargets(activeStack))
  if (previewMode === 'cafeone') {
    return renderCafeOnePreviewBanner(true, normalizedUrlSearch, () =>
      options.onSetPreviewMode('desktop'),
    )
  }
  if (previewMode === 'handheld') {
    const activity = options.handheldActivity
    const rendererKey = runRendererKey(activeStack, options.isOfflineMock)
    return renderHandheldSimBar({
      activity: activity?.rendererKey === rendererKey && activity.count > 0 ? activity : undefined,
      scanDraft: options.simScanDraft,
      radioDrop: options.simulator.network === 'unknown',
      offlineQueue: options.handheldOfflineQueue,
      queuedWrites: options.handheldQueuedWrites,
      targetEnabled: declaredTargets.has('android') || declaredTargets.has('ios'),
      hasScanField: stackHasScanField(activeStack),
      clippedPx: options.handheldClippedPx,
      onAddScanField: options.onAddHandheldScanField,
      onEnableTarget: () => options.onEnableTarget('android'),
      onScanDraftChange: options.onSimScanDraftChange,
      onSimulateScan: options.onSimulateScan,
      onToggleRadioDrop: () =>
        options.onSimulatorChange({
          ...options.simulator,
          network: options.simulator.network === 'unknown' ? 'normal' : 'unknown',
        }),
      onToggleOfflineQueue: options.onToggleHandheldOfflineQueue,
      onFlushQueued: options.onFlushHandheldQueue,
      onExit: () => options.onSetPreviewMode('desktop'),
    })
  }
  if (previewMode === 'ignition') {
    return renderIgnitionSimBar({
      spec: activeStack,
      bridge: options.ignitionTagBridge,
      gatewayConnected: options.ignitionGatewayConnected,
      perspectiveDark: options.ignitionPerspectiveDark,
      reauthSimulated: options.ignitionReauthOpen,
      targetEnabled: declaredTargets.has('ignition'),
      onEnableTarget: () => options.onEnableTarget('ignition'),
      onToggleGateway: options.onToggleIgnitionGateway,
      onToggleDarkTheme: options.onToggleIgnitionDark,
      onToggleReauth: options.onToggleIgnitionReauth,
      onResetTags: options.onResetIgnitionTags,
      onAddSampleTags: options.onAddSampleIgnitionTags,
      onExit: () => options.onSetPreviewMode('desktop'),
    })
  }
  return null
}

function resolveDeviceScaleViewportMix(previewMode: StagePreviewMode) {
  if (previewMode === 'handheld') {
    return handheldScaleViewport
  }
  return previewMode === 'ignition' ? ignitionScaleViewport : undefined
}

function renderDeviceOfflineStatement(view: ActiveViewOptions): RemixNode {
  if (view.previewMode !== 'handheld' || !view.handheldOfflineQueue) {
    return null
  }
  return (
    <p mix={deviceOfflineStatement}>
      <Icon name="alert" size={12} />
      Device offline — writes queue locally until reconnected
    </p>
  )
}

/** What the handheld preview adds to the app: the offline warning before a write, and Studio's Activity slot. */
function handheldRendererProps(view: ActiveViewOptions, rendererKey: string) {
  if (view.previewMode !== 'handheld') {
    return {}
  }
  return {
    offlineNote: view.handheldOfflineQueue ? HANDHELD_OFFLINE_NOTE : undefined,
    onActivityControl: (count: number, open: () => void) =>
      view.onHandheldActivity({ rendererKey, count, open }),
  }
}

function resolveRunStageEffectMode(view: ActiveViewOptions): 'simulation' | 'preview' | 'live' {
  if (view.isOfflineMock) {
    return 'simulation'
  }
  if (
    view.simulator.network === 'dryRun' ||
    hasSimulatorIdentityOverride(view.simulator, view.e1)
  ) {
    return 'preview'
  }
  return 'live'
}

function renderDeviceStageBezel(options: {
  readonly view: ActiveViewOptions
  readonly activeStack: StackSpec
  readonly runE1: EnterpriseOne
  readonly normalizedUrlSearch: string | undefined
}): RemixNode {
  const { view, activeStack, runE1, normalizedUrlSearch } = options
  const { previewMode } = view
  const isIgnitionDark = previewMode === 'ignition' && view.ignitionPerspectiveDark
  const showDeviceTitle = previewMode === 'handheld' || previewMode === 'ignition'
  const rendererKey = runRendererKey(activeStack, view.isOfflineMock)
  const innerScreen = (
    <div
      data-ignition-dark={isIgnitionDark ? 'true' : undefined}
      mix={[...resolveDeviceScreenMix(view), isIgnitionDark ? darkThemeScope : undefined]}
    >
      {showDeviceTitle ? (
        <div mix={deviceStackTitle}>
          {activeStack.meta.title}
          {previewMode === 'handheld' && view.handheldOfflineQueue ? (
            <span role="status" mix={offlineQueueNotice} data-handheld-offline-sim="true">
              <StatusBadge
                tone="warning"
                icon="alert"
                label={`Offline · ${view.handheldQueuedWrites} queued`}
              />
            </span>
          ) : null}
        </div>
      ) : null}
      <StackRenderer
        key={rendererKey}
        spec={activeStack}
        enterpriseOne={runE1}
        effectMode={resolveRunStageEffectMode(view)}
        urlSearch={normalizedUrlSearch}
        roles={view.simulator.roles}
        viewport={resolveStageViewport(previewMode)}
        tagBridge={previewMode === 'ignition' ? view.ignitionTagBridge : undefined}
        gatewayConnected={previewMode === 'ignition' ? view.ignitionGatewayConnected : true}
        simulatedScan={view.simulatedScan}
        stateOverrideCommand={view.stateOverrideCommand}
        inspectMode={view.inspectMode}
        onInspectTarget={view.onInspectTarget}
        onStateChange={view.onLiveStateChange}
        onConnectAis={view.onConnectAis}
        {...handheldRendererProps(view, rendererKey)}
      />
    </div>
  )
  const scaleWrap = resolveDeviceScaleViewportMix(previewMode)
  return (
    <div mix={resolveDeviceBezelMix(previewMode)}>
      {renderDeviceStatusStrip(previewMode, view.simulator.environment)}
      {renderDeviceOfflineStatement(view)}
      <div mix={scaleWrap}>{innerScreen}</div>
    </div>
  )
}

/** Names the Run session truthfully to match its active `effectMode` (live E1 vs offline mock). */
export function resolveRunConnectionLabel(
  isOfflineMock: boolean,
  directAisConnected: boolean,
): string {
  if (isOfflineMock) {
    return 'Offline Sandbox · sample data'
  }
  return directAisConnected ? 'Live AIS' : 'Live E1 session'
}

/** Holds the simulated handheld's writes on the device while it is offline: each is counted and answered here, never sent to JD Edwards. */
function queueOfflineHandheldWrites(
  base: EnterpriseOne,
  mutationNames: ReadonlySet<string>,
  onQueued: () => void,
): EnterpriseOne {
  const client = wrapOrchestrationClient(base.client, async (call, next) => {
    if (resolveSimulatedMode(call, mutationNames) === 'read') {
      return next()
    }
    onQueued()
    return {
      jde__status: 'SUCCESS',
      jde__simpleMessage: 'Queued on this simulated device. Nothing was sent to JD Edwards.',
    }
  })
  return { ...base, client }
}

function renderRunStageView(options: ActiveViewOptions, activeStack: StackSpec): RemixNode {
  const mutationNames = new Set(
    Object.values(activeStack.orchestrations)
      .filter((binding) => binding.mode === 'mutation')
      .map((binding) => binding.name),
  )
  const deviceOffline = options.previewMode === 'handheld' && options.handheldOfflineQueue
  const runE1 = wrapSimulatedEnterpriseOne(
    deviceOffline
      ? queueOfflineHandheldWrites(options.e1, mutationNames, options.onQueueHandheldWrite)
      : options.e1,
    options.simulator,
    mutationNames,
    options.onRecordTrace,
    activeStack.orchestrations,
  )
  const activeCardTitle = activeStack.cards.find((c) => c.id === options.activeRunCardId)?.title
  const normalizedUrlSearch = normalizeUrlSearch(options.simulator.urlSearch)
  const { previewMode } = options
  const isHandheld = previewMode === 'handheld'
  const previewBar = renderStagePreviewBars(options, activeStack, normalizedUrlSearch)
  const connectionLabel = resolveRunConnectionLabel(
    options.isOfflineMock,
    options.directAisConnected,
  )
  return (
    <section mix={stageWrap}>
      <RunSimulatorBar
        base={options.e1}
        spec={activeStack}
        config={options.simulator}
        connectionLabel={connectionLabel}
        traces={options.traces}
        liveState={options.liveState}
        stateDiffs={options.stateDiffs}
        activeCardId={options.activeRunCardId}
        activeCardTitle={activeCardTitle}
        allowedUrlParams={activeStack.urlParams}
        referencedRoles={collectSpecReferencedRoles(activeStack)}
        inspectMode={options.inspectMode}
        onToggleInspectMode={options.onToggleInspectMode}
        onChange={options.onSimulatorChange}
        onReset={options.onSimulatorReset}
        onClearTraces={options.onClearTraces}
        onFixBindingInDesign={options.onFixBindingInDesign}
        onJumpSelection={options.onInspectTarget}
        onOverrideStateKey={options.isOfflineMock ? options.onOverrideStateKey : undefined}
      />
      {renderRunStageHeader(
        activeStack,
        options.activeRunCardId ?? activeStack.initialCard,
        previewMode,
        options.onSetPreviewMode,
      )}
      {!isHandheld ? previewBar : null}
      <div mix={isHandheld ? handheldWorkspaceGrid : resolveStageContainerMix(previewMode)}>
        {isHandheld ? previewBar : null}
        {renderDeviceStageBezel({ view: options, activeStack, runE1, normalizedUrlSearch })}
      </div>
    </section>
  )
}

function renderMissingStackState(options: ActiveViewOptions): RemixNode {
  return (
    <StateScreen
      icon="alert"
      tone="warning"
      title={`App "${options.missingStackId}" was not found`}
      message={
        options.remixError
          ? `${options.remixError} Open your default app, import a saved .stack.json file, or create a new app.`
          : 'This browser does not have a local draft with that app ID. Open your default app, import a saved .stack.json file, or create a new app.'
      }
      actions={
        <div mix={missingStackActions}>
          {options.onRemixFromJde ? (
            <Button
              variant="primary"
              disabled={options.remixBusy}
              onPress={() => options.onRemixFromJde?.()}
            >
              {options.remixBusy ? 'Loading from JD Edwards…' : 'Load published app from JDE'}
            </Button>
          ) : null}
          <Button
            variant={options.onRemixFromJde ? 'secondary' : 'primary'}
            onPress={() => options.onDismissMissingStack?.()}
          >
            Open default app
          </Button>
          <Button variant="secondary" onPress={() => options.onOpenImportFromMissing?.()}>
            <Icon name="upload" size={14} />
            Import .stack.json
          </Button>
          <Button variant="secondary" onPress={() => options.onStartCreateFromMissing?.()}>
            Create new app
          </Button>
        </div>
      }
    />
  )
}

function resolveStudioDiscoveredOrchestrations(
  spec: StackSpec,
): readonly DiscoveredOrchestration[] {
  const byName = new Map<string, DiscoveredOrchestration>()
  for (const contract of CORE_JDE_ORCHESTRATION_CONTRACTS) {
    byName.set(contract.orchestrationName, {
      name: contract.orchestrationName,
      description: contract.label,
      inputFormat: 'JDE Standard',
      inputs: contract.inputs.map((i) => ({
        name: i.name,
        type: i.type,
        required: i.required,
      })),
      outputs: contract.outputs.map((o) => ({ name: o.name, type: o.type })),
    })
  }
  for (const binding of Object.values(spec.orchestrations)) {
    if (!byName.has(binding.name)) {
      byName.set(binding.name, {
        name: binding.name,
        description: binding.label ?? binding.name,
        inputFormat: 'JDE Standard',
        inputs: [],
        outputs: [],
      })
    }
  }
  return [...byName.values()]
}

function readCorporateAllowedAiProviders(): readonly AiCopilotProvider[] | undefined {
  const hostGlobal = globalThis as { readonly __RONDO_ALLOWED_AI_PROVIDERS__?: unknown }
  const raw = hostGlobal.__RONDO_ALLOWED_AI_PROVIDERS__
  if (!Array.isArray(raw)) {
    return undefined
  }
  return raw.filter((v): v is AiCopilotProvider => typeof v === 'string')
}

function renderActiveStackBody(options: ActiveViewOptions, activeStack: StackSpec): RemixNode {
  if (options.mode === 'design') {
    return (
      <VisualStudio
        spec={activeStack}
        enterpriseOne={options.e1}
        offline={options.isOfflineMock}
        directAisConnected={options.directAisConnected}
        initialSelection={options.pendingDesignSelection}
        initialCardId={options.initialDesignCardId}
        initialViewport={options.initialDesignViewport}
        initialPanel={options.initialDesignPanel}
        initialFocusMode={options.initialDesignFocusMode}
        lastFailedTrace={options.traces.find((t) => t.status === 'error' || t.status === 'unknown')}
        discoveredOrchestrations={resolveStudioDiscoveredOrchestrations(activeStack)}
        allowedProviders={readCorporateAllowedAiProviders()}
        onOpenInOrchestrator={options.onOpenInOrchestrator}
        onChange={options.onUpdateInPlace}
        stackActions={options.stackActions}
      />
    )
  }
  return options.mode === 'json' ? (
    <SpecEditorPanel spec={activeStack} onApply={options.onSelectOrInsert} />
  ) : null
}

function renderActiveView(options: ActiveViewOptions): RemixNode {
  const { e1 } = options
  const isOrch = !options.creating && options.mode === 'orchestrator'
  const showOrch = isOrch || options.orchestratorMounted
  const orchestratorNode = showOrch ? (
    <div
      mix={orchKeepalive}
      style={{ display: isOrch ? 'flex' : 'none' }}
      data-orchestrator-keepalive="true"
    >
      <OrchestratorStudio
        active={isOrch}
        studioClient={options.studioClient}
        studioWriteClient={options.studioWriteClient}
        studioDebugSession={options.studioDebugSession}
        enterpriseOne={e1}
        stacks={options.orchestratorStacks}
        initialTab={options.initialOrchestratorTab}
        focusOrchestrationName={options.focusOrchestrationName}
        returnStackTitle={options.returnStackTitle}
        onReturnToStack={options.onReturnToStack}
        onOpenStack={options.onOpenStackInDesign}
        onCreateStackFromOrchestration={options.onCreateStackFromOrchestration}
        onCaptureGoldenFixture={options.onCaptureGoldenFixture}
      />
    </div>
  ) : null

  if (isOrch) {
    return orchestratorNode
  }
  if (options.creating) {
    return (
      <>
        {orchestratorNode}
        <section mix={stageWrap}>
          <div mix={createHeader}>
            <div>
              <h2 mix={stageTitle}>Create a new app</h2>
              <p mix={stageDesc}>
                {
                  'Pick a ready-made template, connect a JD Edwards orchestration, or import a saved app file.'
                }
              </p>
            </div>
            <div mix={createActions}>
              <Button size="sm" variant="secondary" onPress={options.onCancelCreate}>
                ← Back to app
              </Button>
            </div>
          </div>
          <DiscoverPanel
            client={options.e1.client}
            existingIds={options.catalogIds}
            onCreateStack={options.onSelectOrInsert}
          />
        </section>
      </>
    )
  }
  if (options.missingStackId !== undefined) {
    return (
      <>
        {orchestratorNode}
        {renderMissingStackState(options)}
      </>
    )
  }
  const { activeStack } = options
  if (activeStack === undefined) {
    return orchestratorNode
  }
  const isRun = options.mode === 'run'
  const runNode =
    isRun || options.runMounted ? (
      <div style={{ display: isRun ? 'block' : 'none' }} data-run-keepalive="true">
        {renderRunStageView(options, activeStack)}
      </div>
    ) : null
  return (
    <>
      {orchestratorNode}
      {runNode}
      {renderActiveStackBody(options, activeStack)}
    </>
  )
}

function renderEnvironmentSwitch(options: {
  readonly canToggleSandbox: boolean
  readonly isOfflineMock: boolean
  readonly directAisConnected: boolean
  readonly liveEnvLabel: string
  readonly onToggleSandbox: () => void
  readonly onOpenDirectAis: () => void
}): RemixNode {
  const {
    canToggleSandbox,
    isOfflineMock,
    directAisConnected,
    liveEnvLabel,
    onToggleSandbox,
    onOpenDirectAis,
  } = options
  if (canToggleSandbox) {
    return (
      <div mix={envSwitchGroup} role="group" aria-label="EnterpriseOne connection mode">
        <button
          type="button"
          aria-pressed={isOfflineMock}
          mix={[
            envSegBtn,
            isOfflineMock ? envSegSandboxActive : undefined,
            on('click', () => {
              if (!isOfflineMock) {
                onToggleSandbox()
              }
            }),
          ]}
        >
          Sandbox
        </button>
        <Tooltip
          align="end"
          label={
            isOfflineMock
              ? `Switch to live JD Edwards AIS (${liveEnvLabel})`
              : `Connected to live JD Edwards AIS (${liveEnvLabel}) — click to configure`
          }
        >
          <button
            type="button"
            aria-pressed={!isOfflineMock}
            mix={[
              envSegBtn,
              !isOfflineMock ? envSegLiveActive : undefined,
              on('click', () => (isOfflineMock ? onToggleSandbox() : onOpenDirectAis())),
            ]}
          >
            <span
              aria-hidden="true"
              mix={[envSegDot, !isOfflineMock ? envSegDotLive : undefined]}
            />
            {`Live · ${liveEnvLabel}`}
          </button>
        </Tooltip>
      </div>
    )
  }
  return (
    <button
      type="button"
      mix={[
        envSingleBtn,
        directAisConnected && !isOfflineMock ? envSegLiveActive : envSegSandboxActive,
        on('click', onOpenDirectAis),
      ]}
    >
      <span
        aria-hidden="true"
        mix={[envSegDot, directAisConnected && !isOfflineMock ? envSegDotLive : undefined]}
      />
      {directAisConnected && !isOfflineMock ? `Live · ${liveEnvLabel}` : 'Connect AIS'}
    </button>
  )
}

function renderNarrowToolbarOverflow(options: {
  readonly isOrchestrator: boolean
  readonly isMissing: boolean
  readonly onOpenImport: () => void
  readonly onOpenHealthCheck: () => void
  readonly onOpenPromotion: () => void
}): RemixNode {
  const { isOrchestrator, isMissing, onOpenImport, onOpenHealthCheck, onOpenPromotion } = options
  return (
    <details mix={narrowOverflowMenu}>
      <summary mix={narrowOverflowTrigger} aria-label="More Stack tools">
        <span>Tools</span>
      </summary>
      <div mix={narrowOverflowPop}>
        {!isOrchestrator ? (
          <Button size="sm" variant="ghost" onPress={onOpenImport}>
            <Icon name="upload" size={13} />
            Import .stack.json
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onPress={onOpenHealthCheck}>
          <Icon name="activity" size={13} />
          JDE connection check
        </Button>
        {!isOrchestrator ? (
          <Button size="sm" variant="ghost" disabled={isMissing} onPress={onOpenPromotion}>
            <Icon name="cloudUpload" size={13} />
            Promote
          </Button>
        ) : null}
      </div>
    </details>
  )
}

function renderWorkbenchToolbar(options: {
  readonly catalog: readonly StackSpec[]
  readonly selectedId: string
  readonly mode: WorkbenchMode
  readonly creating: boolean
  readonly missingStack?: boolean | undefined
  readonly canExport: boolean
  readonly exporting: boolean
  readonly directAisConnected: boolean
  readonly isOfflineMock: boolean
  readonly liveEnvLabel: string
  readonly canToggleSandbox: boolean
  readonly onToggleSandbox: () => void
  readonly onSelectStack: (id: string) => void
  readonly onStartCreate: () => void
  readonly onOpenImport: () => void
  readonly onOpenDirectAis: () => void
  readonly onOpenHealthCheck: () => void
  readonly onOpenPromotion: () => void
  readonly onSelectMode: (mode: WorkbenchMode) => void
  readonly onExport: () => void
}): RemixNode {
  const isOrchestrator = !options.creating && options.mode === 'orchestrator'
  const isMissing = options.missingStack === true
  return (
    <div mix={[card, toolbar]}>
      <div mix={toolbarLeft}>
        {isOrchestrator ? (
          <div mix={orchToolbarBrand}>
            <span mix={orchToolbarTitle}>JDE Orchestrator Studio</span>
            <span mix={orchToolbarSub}>Orchestrations and components</span>
          </div>
        ) : (
          <div mix={docGroup}>
            <div mix={pickerWrap}>
              <label for="stack-picker" mix={pickerLabel}>
                App
              </label>
              <Select
                id="stack-picker"
                ariaLabel="Active app"
                size="sm"
                disabled={isMissing}
                value={isMissing ? '' : options.selectedId}
                placeholder={isMissing ? 'App not found' : undefined}
                options={options.catalog.map((item) => ({
                  value: item.meta.id,
                  label: item.meta.title,
                }))}
                onChange={(value) => options.onSelectStack(value)}
              />
            </div>
            <Button size="sm" variant="secondary" onPress={options.onStartCreate}>
              + New
            </Button>
            <span mix={wideOnlyBtn}>
              <Tooltip label="Import" align="start">
                <Button size="sm" variant="ghost" ariaLabel="Import" onPress={options.onOpenImport}>
                  <Icon name="upload" size={14} />
                  <span mix={roomyLabel}>Import</span>
                </Button>
              </Tooltip>
            </span>
          </div>
        )}
      </div>

      <div role="tablist" aria-label="Active Stack view" mix={tabStrip}>
        {MODES.map(([mode, label, icon]) => {
          const active = !isMissing && !options.creating && options.mode === mode
          return (
            <button
              key={mode}
              type="button"
              role="tab"
              aria-selected={active}
              title={mode === 'json' ? 'Advanced app definition (JSON)' : undefined}
              mix={[
                active ? tabButtonActive : tabButtonInactive,
                mode === 'json' && !active ? tabButtonSubtle : undefined,
                on('click', () => options.onSelectMode(mode)),
              ]}
            >
              <Icon name={icon} size={14} />
              <span>{label}</span>
            </button>
          )
        })}
      </div>

      <div mix={toolbarRight}>
        <span mix={wideOnlyBtn}>
          <Tooltip label="Health" align="end">
            <Button
              size="sm"
              variant="ghost"
              ariaLabel="Health"
              onPress={options.onOpenHealthCheck}
            >
              <Icon name="activity" size={14} />
              <span mix={roomyLabel}>Health</span>
            </Button>
          </Tooltip>
        </span>
        {!isOrchestrator ? (
          <span mix={wideOnlyBtn}>
            <Button
              size="sm"
              variant="ghost"
              disabled={isMissing}
              onPress={options.onOpenPromotion}
            >
              <Icon name="cloudUpload" size={14} />
              Promote
            </Button>
          </span>
        ) : null}
        {renderNarrowToolbarOverflow({
          isOrchestrator,
          isMissing,
          onOpenImport: options.onOpenImport,
          onOpenHealthCheck: options.onOpenHealthCheck,
          onOpenPromotion: options.onOpenPromotion,
        })}
        {renderEnvironmentSwitch({
          canToggleSandbox: options.canToggleSandbox,
          isOfflineMock: options.isOfflineMock,
          directAisConnected: options.directAisConnected,
          liveEnvLabel: options.liveEnvLabel,
          onToggleSandbox: options.onToggleSandbox,
          onOpenDirectAis: options.onOpenDirectAis,
        })}
        {!isOrchestrator ? (
          <Button
            size="sm"
            variant="primary"
            disabled={isMissing || !options.canExport || options.exporting}
            onPress={options.onExport}
          >
            <span mix={wideOnlyBtn}>
              <Icon name="download" size={14} />
            </span>
            {options.exporting ? 'Preparing…' : 'Export / Deploy'}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

interface ExportArchiveOutcome {
  readonly notice: ExportNotice
  readonly handoff?: ExportHandoffResult | undefined
}

function downloadStackJson(spec: StackSpec): {
  readonly filename: string
  readonly byteLength: number
} {
  const filename = `${spec.meta.id}.stack.json`
  const bytes = new TextEncoder().encode(JSON.stringify(spec, null, 2))
  triggerDownload(filename, bytes, 'application/json')
  return { filename, byteLength: bytes.byteLength }
}

async function exportStackArchive(
  spec: StackSpec,
  version: string,
  trustManifest?: StackTrustManifest,
): Promise<ExportArchiveOutcome> {
  try {
    const deepFindings = await lintStackSpecForPublishAsync(spec)
    if (hasLintErrors(deepFindings)) {
      const firstErr = deepFindings.find((f) => f.severity === 'error')
      return {
        notice: {
          tone: 'danger',
          headline: 'Fix preflight errors before exporting',
          guidance: firstErr
            ? `${firstErr.location}: ${firstErr.message}`
            : 'Resolve all preflight errors in Design mode first.',
        },
      }
    }
    const warnings = deepFindings.filter((f) => f.severity === 'warning')
    const baked = await bakeCurrentPageStackZip({
      spec,
      title: spec.meta.title,
      version,
      ...(trustManifest !== undefined ? { trustManifest } : {}),
    })
    if (baked !== undefined) {
      const filename = `${spec.meta.id}-classic-page.zip`
      triggerDownload(filename, baked.bytes, 'application/zip')
      return {
        notice: {
          tone: 'success',
          headline: `Exported ${filename}`,
          guidance: `Ready for EnterpriseOne Manage Content - Classic Pages (${baked.files.length} files, ${(baked.bytes.byteLength / 1024).toFixed(1)} kB).`,
        },
        handoff: {
          kind: 'zip',
          filename,
          byteLength: baked.bytes.byteLength,
          files: baked.files,
          warnings,
        },
      }
    }
    const jsonOut = downloadStackJson(spec)
    return {
      notice: {
        tone: 'info',
        headline: `Downloaded ${jsonOut.filename}`,
        guidance: `Run \`pnpm stack:bake ${jsonOut.filename}\` or export from a built Classic Page (\`pnpm e1:shell studio\`) to download the full Oracle Classic Page \`.zip\`.`,
      },
      handoff: {
        kind: 'json',
        filename: jsonOut.filename,
        byteLength: jsonOut.byteLength,
        files: [],
        warnings,
      },
    }
  } catch (caught: unknown) {
    return {
      notice: {
        tone: 'danger',
        headline: 'Could not export Classic Page zip',
        guidance: caught instanceof Error ? caught.message : String(caught),
      },
    }
  }
}

function renderBakedFailurePage(
  failure: Extract<BakedStackBoot, { readonly kind: 'missing' | 'invalid' }>,
  theme: ThemeMode,
  onToggleTheme: () => void,
): RemixNode {
  const embeddedInJas = findHost() !== undefined
  const isMissing = failure.kind === 'missing'
  const title = isMissing
    ? 'Classic Page stack package is missing'
    : 'Classic Page stack configuration is invalid'
  const message = isMissing
    ? 'This Classic Page package is missing its stack definition (./stack.js). Re-export the Classic Page package and upload it again in EnterpriseOne.'
    : 'This Classic Page package contains an invalid stack configuration and cannot open. Re-export the Classic Page package and upload it again in EnterpriseOne.'
  return (
    <PageShell
      theme={theme}
      compact={embeddedInJas}
      header={
        <PageHeader
          title="Classic Page unavailable"
          subtitle="Package configuration error"
          version={buildVersion}
          theme={theme}
          compact={embeddedInJas}
          onToggleTheme={onToggleTheme}
        />
      }
    >
      <StateScreen
        icon="alert"
        tone="danger"
        title={title}
        message={message}
        technicalDetails={failure.kind === 'invalid' ? failure.detail : undefined}
        actions={
          <Button variant="primary" onPress={() => window.location.reload()}>
            <Icon name="rotate" />
            Reload
          </Button>
        }
      />
    </PageShell>
  )
}

function readUrlBranchPlant(): string {
  if (typeof window === 'undefined') {
    return ''
  }
  const params = new URLSearchParams(window.location.search)
  return params.get('branchPlant')?.trim() || params.get('mcu')?.trim() || ''
}

function resolveBakedOperatingContext(
  e1: EnterpriseOne | undefined,
  hydratedEntitlements: readonly string[] | undefined,
): HostOperatingContext {
  const branchFromUrl = readUrlBranchPlant()
  const fallbackRoles = e1?.user.role ? [e1.user.role] : []
  const roleList = e1?.user.roles ?? fallbackRoles
  const entitlements = hydratedEntitlements ?? (roleList.length > 0 ? roleList : undefined)
  return {
    ...(branchFromUrl !== '' ? { branchPlant: branchFromUrl } : {}),
    ...(entitlements !== undefined ? { entitlements } : {}),
  }
}

function renderBakedPage(
  bakedSpec: StackSpec,
  conn: ResolvedConnection,
  theme: ThemeMode,
  onToggleTheme: () => void,
  hydratedEntitlements?: readonly string[],
): RemixNode {
  const e1 = conn.enterpriseOne
  const embeddedInJas = findHost() !== undefined
  const operatingContext = resolveBakedOperatingContext(e1, hydratedEntitlements)
  return (
    <PageShell
      theme={theme}
      compact={embeddedInJas}
      header={
        <PageHeader
          title={bakedSpec.meta.title}
          subtitle={bakedSpec.meta.subtitle}
          version={buildVersion}
          user={e1?.user}
          theme={theme}
          compact={embeddedInJas}
          onToggleTheme={onToggleTheme}
          onPrint={bakedSpec.meta.printable !== false ? () => window.print() : undefined}
        />
      }
    >
      {conn.error || e1 === undefined ? (
        renderUnavailable(
          bakedSpec.meta.title,
          conn.error ?? `Open ${bakedSpec.meta.title} from JD Edwards EnterpriseOne to continue.`,
        )
      ) : (
        <StackRenderer
          spec={bakedSpec}
          enterpriseOne={e1}
          operatingContext={operatingContext}
          effectMode={conn.isOfflineMock ? 'simulation' : 'live'}
        />
      )}
    </PageShell>
  )
}

function resolveBakedStackBoot(bakedSpec: StackSpec | undefined): BakedStackBoot {
  return bakedSpec !== undefined ? { kind: 'ready', spec: bakedSpec } : readBakedStack()
}

function renderBakedBoot(
  bakedBoot: BakedStackBoot,
  resolveConnection: () => ResolvedConnection,
  theme: ThemeMode,
  onToggleTheme: () => void,
  hydratedEntitlements?: readonly string[],
): RemixNode | undefined {
  switch (bakedBoot.kind) {
    case 'ready':
      return renderBakedPage(
        bakedBoot.spec,
        resolveConnection(),
        theme,
        onToggleTheme,
        hydratedEntitlements,
      )
    case 'missing':
    case 'invalid':
      return renderBakedFailurePage(bakedBoot, theme, onToggleTheme)
    case 'unbaked':
      return undefined
    default:
      return assertNever(bakedBoot)
  }
}

interface WorkbenchState {
  fallback: ResolvedConnection | undefined
  offlineHost: EnterpriseOne | undefined
  devStudioGateway: StudioGatewayStatusInfo | undefined
  devGatewayProbed: boolean
  catalog: StackSpec[]
  selectedId: string
  missingStackId: string | undefined
  remixBusy: boolean
  remixError: string | undefined
  initialSimNetwork: SimulatedNetworkMode | undefined
  initialDesignCardId: string | undefined
  initialDesignViewport: CanvasViewportMode | undefined
  initialDesignPanel: StudioInitialPanel | undefined
  initialDesignFocusMode: boolean
  activeMode: WorkbenchMode
  orchestratorMounted: boolean
  runMounted: boolean
  creating: boolean
  exporting: boolean
  activeOverlay: WorkbenchActiveOverlay
  exportWarnings: readonly LintFinding[]
  exportNotice: ExportNotice | undefined
  exportHandoff: ExportHandoffResult | undefined
  simulator: SimulatorConfig | undefined
  runTraces: SimulatorCallTrace[]
  liveState: Readonly<Record<string, unknown>> | undefined
  stateDiffs: readonly StateDiffEntry[]
  stateOverrideCommand:
    | { readonly seq: number; readonly key: string; readonly value: unknown }
    | undefined
  activeRunCardId: string | undefined
  pendingDesignSelection: StackSelection | undefined
  inspectMode: boolean
  previewMode: StagePreviewMode
  ignitionGatewayConnected: boolean
  ignitionPerspectiveDark: boolean
  handheldOfflineQueue: boolean
  handheldQueuedWrites: number
  handheldClippedPx: number
  handheldActivity: HandheldActivity | undefined
  ignitionTagBridge: MemoryTagBridge
  simScanDraft: string
  simulatedScan: { readonly seq: number; readonly value: string } | undefined
  directConnection: DirectAisConnection | undefined
  offlineSandboxActive: boolean
  studioClient: StudioReadClient
  studioWriteClient: StudioWriteClient
  studioDebugSession: StudioReadSession | undefined
  studioClientKey: string
  readonly initialOrchestratorTab: StudioTab | undefined
  focusOrchestrationName: string | undefined
  returnToStackId: string | undefined
}

function readInitialModeFromUrl(override?: WorkbenchMode): WorkbenchMode {
  if (override !== undefined) {
    return override
  }
  try {
    const mode = new URLSearchParams(window.location.search).get('mode')
    if (mode === 'orchestrator' || mode === 'design' || mode === 'json' || mode === 'run') {
      return mode
    }
  } catch {
    // Non-browser environment
  }
  return 'run'
}

function readInitialPreviewFromUrl(override?: StagePreviewMode): StagePreviewMode {
  if (override !== undefined) {
    return override
  }
  try {
    const preview = new URLSearchParams(window.location.search).get('preview')
    if (
      preview === 'desktop' ||
      preview === 'cafeone' ||
      preview === 'handheld' ||
      preview === 'ignition'
    ) {
      return preview
    }
  } catch {
    // Non-browser environment
  }
  return 'desktop'
}

function readUrlParam(key: string): string | undefined {
  try {
    const val = new URLSearchParams(window.location.search).get(key)?.trim()
    return val && val !== '' ? val : undefined
  } catch {
    return undefined
  }
}

function readInitialThemeFromUrl(): ThemeMode | undefined {
  const raw = readUrlParam('theme')
  return raw === 'dark' || raw === 'light' || raw === 'high-contrast' ? raw : undefined
}

function readInitialSimFromUrl(): SimulatedNetworkMode | undefined {
  const raw = readUrlParam('sim')
  if (
    raw === 'normal' ||
    raw === 'dryRun' ||
    raw === 'slow' ||
    raw === 'error' ||
    raw === 'unknown' ||
    raw === 'empty'
  ) {
    return raw
  }
  return undefined
}

function readInitialViewportFromUrl(): CanvasViewportMode | undefined {
  const raw = readUrlParam('viewport')
  if (
    raw === 'full' ||
    raw === 'e1' ||
    raw === 'cafeone' ||
    raw === 'handheld' ||
    raw === 'hmi' ||
    raw === 'print'
  ) {
    return raw
  }
  return undefined
}

function readInitialPanelFromUrl(): StudioInitialPanel | undefined {
  const raw = readUrlParam('panel')
  if (
    raw === 'outline' ||
    raw === 'copilot' ||
    raw === 'preflight' ||
    raw === 'history' ||
    raw === 'flowMap'
  ) {
    return raw
  }
  return undefined
}

function readInitialOrchestratorTabFromUrl(): StudioTab | undefined {
  const raw = readUrlParam('tab')
  if (raw === 'flow' || raw === 'impact' || raw === 'test' || raw === 'diff' || raw === 'ops') {
    return raw
  }
  return undefined
}

function readInitialStackIdFromUrl(
  catalog: readonly StackSpec[],
  fallbackId: string,
  override?: string,
): { readonly selectedId: string; readonly missingStackId: string | undefined } {
  const candidate = override ?? readUrlParam('stack')
  if (candidate !== undefined) {
    if (catalog.some((item) => item.meta.id === candidate)) {
      return { selectedId: candidate, missingStackId: undefined }
    }
    return { selectedId: fallbackId, missingStackId: candidate }
  }
  return { selectedId: fallbackId, missingStackId: undefined }
}

function isMockOnlySample(spec: StackSpec | undefined): boolean {
  if (spec === undefined) {
    return false
  }
  if (!SAMPLE_STACKS.some((sample) => sample.meta.id === spec.meta.id)) {
    return false
  }
  return Object.values(spec.orchestrations).some(
    (b) => b.dataService === undefined && b.name.startsWith('DEMO_ORCH_'),
  )
}

function ensureLiveFriendlyDefault(
  catalog: readonly StackSpec[],
  selectedId: string,
): { readonly catalog: StackSpec[]; readonly selectedId: string } {
  const active = catalog.find((item) => item.meta.id === selectedId) ?? catalog[0]
  if (!isMockOnlySample(active)) {
    return { catalog: [...catalog], selectedId }
  }
  const existingLive = catalog.find((item) => item.meta.id === 'ba-lot-qa-disposition')
  if (existingLive !== undefined) {
    return { catalog: [...catalog], selectedId: existingLive.meta.id }
  }
  const liveDefault = buildLotQaDispositionStack(new Set(catalog.map((s) => s.meta.id)))
  return { catalog: [liveDefault, ...catalog], selectedId: liveDefault.meta.id }
}

function createWorkbenchState(options: {
  readonly hasProvidedHost: boolean
  readonly defaultOfflineSandbox: boolean
  readonly initialMode?: WorkbenchMode | undefined
  readonly initialPreview?: StagePreviewMode | undefined
  readonly initialStackId?: string | undefined
  readonly onModeChange?: ((mode: WorkbenchMode) => void) | undefined
}): WorkbenchState {
  const initial = loadDraftCatalog()
  const initialMode = readInitialModeFromUrl(options.initialMode)
  const initialPreview = readInitialPreviewFromUrl(options.initialPreview)
  const isLiveStart =
    !options.hasProvidedHost &&
    (findHost() !== undefined || (import.meta.env.DEV && config.aisProxyPath !== undefined))
  const resolved = isLiveStart
    ? ensureLiveFriendlyDefault(initial.catalog, initial.selectedId)
    : initial
  const { selectedId, missingStackId } = readInitialStackIdFromUrl(
    resolved.catalog,
    resolved.selectedId,
    options.initialStackId,
  )
  return {
    fallback: undefined,
    offlineHost: undefined,
    devStudioGateway: undefined,
    devGatewayProbed: false,
    catalog: resolved.catalog,
    selectedId,
    missingStackId,
    remixBusy: false,
    remixError: undefined,
    initialSimNetwork: readInitialSimFromUrl(),
    initialDesignCardId: readUrlParam('card'),
    initialDesignViewport: readInitialViewportFromUrl(),
    initialDesignPanel: readInitialPanelFromUrl(),
    initialDesignFocusMode: readUrlParam('focus') === '1',
    activeMode: initialMode,
    orchestratorMounted: initialMode === 'orchestrator',
    runMounted: initialMode === 'run',
    creating: false,
    exporting: false,
    activeOverlay: WORKBENCH_OVERLAY_NONE,
    exportWarnings: [],
    exportNotice: undefined,
    exportHandoff: undefined,
    simulator: undefined,
    runTraces: [],
    liveState: undefined,
    stateDiffs: [],
    stateOverrideCommand: undefined,
    activeRunCardId: undefined,
    pendingDesignSelection: undefined,
    inspectMode: false,
    previewMode: initialPreview,
    ignitionGatewayConnected: true,
    ignitionPerspectiveDark: false,
    handheldOfflineQueue: false,
    handheldQueuedWrites: 0,
    handheldClippedPx: 0,
    handheldActivity: undefined,
    ignitionTagBridge: createMemoryTagBridge(),
    simScanDraft: 'LOC-A01',
    simulatedScan: undefined,
    directConnection: undefined,
    offlineSandboxActive: options.defaultOfflineSandbox && findHost() === undefined,
    studioClient: createOfflineStudioClient(),
    studioWriteClient: createOfflineStudioWriteClient(),
    studioDebugSession: undefined,
    studioClientKey: 'offline',
    initialOrchestratorTab: readInitialOrchestratorTabFromUrl(),
    focusOrchestrationName: undefined,
    returnToStackId: undefined,
  }
}

function probeDevStudioGateway(st: WorkbenchState, onRender: () => void): void {
  if (
    st.devGatewayProbed ||
    !import.meta.env.DEV ||
    import.meta.env.MODE === 'test' ||
    config.aisProxyPath === undefined ||
    findHost() !== undefined
  ) {
    return
  }
  st.devGatewayProbed = true
  void probeStudioGatewayStatus('/api/studio').then((data) => {
    if (data === undefined) {
      return
    }
    st.devStudioGateway = data
    if (st.fallback?.isDevProxy && st.fallback.enterpriseOne !== undefined) {
      st.fallback = {
        ...st.fallback,
        enterpriseOne: {
          ...st.fallback.enterpriseOne,
          user: {
            ...st.fallback.enterpriseOne.user,
            environment: data.environment,
            ...(data.username ? { userId: data.username } : {}),
          },
        },
      }
      st.simulator = undefined
    }
    onRender()
  })
}

export function resolveConfirmedStudioDebugSession(
  session: DirectAisConnection['tokenSession'] | undefined,
  gw: StudioGatewayStatusInfo | undefined,
  defaultUser: string | undefined,
): StudioReadSession | undefined {
  if (session) {
    const environment = session.user.environment?.trim() ?? ''
    if (environment === '') {
      return undefined
    }
    return {
      endpoint: session.endpoint,
      token: session.token,
      username: session.user.userId,
      environment,
      role: session.user.role ?? '*ALL',
      deviceName: session.deviceName,
    }
  }
  if (gw?.hasDevAuth && gw.writesAllowed && gw.environment.trim() !== '') {
    return {
      endpoint: gw.mountPath,
      token: '',
      username: gw.username ?? defaultUser ?? 'JDE',
      environment: gw.environment.trim(),
      role: '*ALL',
      deviceName: 'JDE__Studio',
    }
  }
  return undefined
}

function resolveStudioClients(
  st: WorkbenchState,
  isOfflineMock: boolean,
  onRender: () => void,
): {
  readonly readClient: StudioReadClient
  readonly writeClient: StudioWriteClient
  readonly debugSession: StudioReadSession | undefined
} {
  const session = st.directConnection?.tokenSession
  const gw = !isOfflineMock ? st.devStudioGateway : undefined
  let nextKey = 'offline'
  if (session) {
    nextKey = JSON.stringify([
      'direct',
      session.endpoint,
      session.token,
      session.user.environment,
      session.user.userId,
      session.user.role,
    ])
  } else if (gw?.hasDevAuth) {
    nextKey = `gateway:${gw.mountPath}|${gw.environment}|${gw.writesAllowed}`
  }
  if (st.studioClientKey !== nextKey) {
    st.studioClientKey = nextKey
    if (session) {
      const clientKey = nextKey
      const onSessionExpired = () => {
        if (st.studioClientKey !== clientKey) {
          return
        }
        st.activeOverlay = openWorkbenchOverlay('directAis')
        st.exportNotice = {
          tone: 'warning',
          headline: 'EnterpriseOne Studio session expired',
          guidance: 'Re-authenticate to JD Edwards AIS to continue inspecting or saving UDOs.',
        }
        onRender()
      }
      const built = buildDirectStudioClients(session, onSessionExpired)
      st.studioClient = built.readClient
      st.studioWriteClient = built.writeClient
    } else if (gw?.hasDevAuth) {
      const built = buildDevGatewayStudioClients(gw, config.devUserId)
      st.studioClient = built.readClient
      st.studioWriteClient = built.writeClient
    } else {
      st.studioClient = createOfflineStudioClient()
      st.studioWriteClient = createOfflineStudioWriteClient()
    }
    st.studioDebugSession = resolveConfirmedStudioDebugSession(session, gw, config.devUserId)
  }
  return {
    readClient: st.studioClient,
    writeClient: st.studioWriteClient,
    debugSession: st.studioDebugSession,
  }
}

function createStackSpecFromOrchestration(
  doc: OrchestrationDocument,
  existingIds: readonly string[],
): StackSpec {
  const slugBase =
    doc.name
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-')
      .replaceAll(/^-+|-+$/g, '') || 'orchestration-app'
  let id = slugBase
  let suffix = 2
  while (existingIds.includes(id)) {
    id = `${slugBase}-${suffix}`
    suffix += 1
  }
  const generated = generateCardFromOrchestration({
    orchestration: {
      name: doc.name,
      description: doc.description,
      inputFormat: 'JDE Standard',
      version: doc.version,
      omwObjectName: doc.omwObjectName,
      inputs: doc.inputs.map((i) => ({ name: i.name, type: i.type })),
      outputs: doc.outputs.map((o) => ({ name: o.name, type: o.type })),
    },
    target: 'e1',
  })
  const baseSpec: StackSpec = {
    version: 1,
    meta: {
      id,
      title: doc.name,
      description: doc.description || `Generated from ${doc.omwObjectName}`,
      targets: ['e1', 'android'],
    },
    initialState: {},
    initialCard: generated.card.id,
    orchestrations: {},
    cards: [],
  }
  return applyGeneratedCardToSpec(baseSpec, generated)
}

function resetRuntimeStateForStack(st: WorkbenchState, stack: StackSpec | undefined): void {
  st.runTraces = []
  st.liveState = undefined
  st.stateDiffs = []
  st.stateOverrideCommand = undefined
  st.activeRunCardId = undefined
  st.inspectMode = false
  st.pendingDesignSelection = undefined
  st.simulatedScan = undefined
  if (stack === undefined) {
    st.previewMode = 'desktop'
    return
  }
  const targets = resolveStackTargets(stack)
  if (targets.length === 1 && targets[0] === 'ignition') {
    st.previewMode = 'ignition'
    st.ignitionTagBridge.setSnapshot(seedTagSnapshotFromSpec(stack))
  } else if (st.previewMode === 'ignition') {
    st.ignitionTagBridge.setSnapshot(seedTagSnapshotFromSpec(stack))
  } else {
    st.previewMode = 'desktop'
  }
}

function upsertCatalogStack(st: WorkbenchState, next: StackSpec, switchToRun: boolean): void {
  const idx = st.catalog.findIndex((item) => item.meta.id === next.meta.id)
  const switchedStack = st.selectedId !== next.meta.id
  st.catalog =
    idx >= 0 ? st.catalog.map((item, i) => (i === idx ? next : item)) : [next, ...st.catalog]
  st.selectedId = next.meta.id
  st.missingStackId = undefined
  st.creating = false
  if (switchToRun) {
    st.activeMode = 'run'
  }
  if (switchedStack) {
    resetRuntimeStateForStack(st, next)
  }
  st.exportNotice = undefined
  saveDraftCatalog(st.catalog, st.selectedId)
}

function importStackIntoState(st: WorkbenchState, text: string): void {
  const parsed = parseImportedStackJson(text)
  if (!parsed.ok) {
    st.exportNotice = {
      tone: 'danger',
      headline: 'Could not import app JSON',
      guidance: parsed.error,
    }
    return
  }
  upsertCatalogStack(st, parsed.spec, false)
  st.activeMode = 'design'
  st.exportNotice = {
    tone: 'success',
    headline: `Imported ${parsed.spec.meta.title}`,
    guidance: 'Saved locally to your browser drafts and opened in Design mode.',
  }
}

function buildLifecycleActions(
  st: WorkbenchState,
  activeStack: StackSpec | undefined,
  e1: EnterpriseOne | undefined,
  onRender: () => void,
): StackLifecycleActions {
  return {
    canDelete: st.catalog.length > 1,
    onDuplicate: () => {
      if (activeStack !== undefined) {
        const copy = duplicateStackSpec(
          activeStack,
          st.catalog.map((s) => s.meta.id),
        )
        upsertCatalogStack(st, copy, false)
        onRender()
      }
    },
    onDownloadJson: () => {
      if (activeStack === undefined) {
        return
      }
      const bytes = new TextEncoder().encode(`${JSON.stringify(activeStack, null, 2)}\n`)
      triggerDownload(`${activeStack.meta.id}.stack.json`, bytes, 'application/json')
      st.exportNotice = {
        tone: 'success',
        headline: `Downloaded ${activeStack.meta.id}.stack.json`,
        guidance:
          'Share this file with teammates or import it into another Rondo Studio workbench.',
      }
      onRender()
    },
    onDelete: () => {
      if (activeStack !== undefined && st.catalog.length > 1) {
        st.catalog = st.catalog.filter((item) => item.meta.id !== activeStack.meta.id)
        st.selectedId = st.catalog[0]?.meta.id ?? ''
        st.exportNotice = undefined
        saveDraftCatalog(st.catalog, st.selectedId)
        onRender()
      }
    },
    onImportJson: (text) => {
      importStackIntoState(st, text)
      onRender()
    },
    onOpenImportModal: () => {
      st.activeOverlay = openWorkbenchOverlay('import')
      onRender()
    },
    onTestCafeOne: (urlSearch) => {
      const baseSim = st.simulator ?? (e1 ? defaultSimulatorConfig(e1) : undefined)
      if (baseSim !== undefined) {
        st.simulator = { ...baseSim, urlSearch }
      }
      st.creating = false
      st.activeMode = 'run'
      st.previewMode = 'cafeone'
      onRender()
    },
    onResetSamples: () => {
      const reset = clearDraftCatalog()
      st.catalog = reset.catalog
      st.selectedId = reset.selectedId
      st.creating = false
      st.exportNotice = {
        tone: 'info',
        headline: 'Restored built-in sample apps',
        guidance: 'Local browser drafts have been cleared.',
      }
      onRender()
    },
  }
}

function renderWorkbenchNotices(
  exportNotice: ExportNotice | undefined,
  onDismissExportNotice: () => void,
): RemixNode {
  if (!exportNotice) {
    return null
  }
  return (
    <Banner
      tone={exportNotice.tone}
      headline={exportNotice.headline}
      guidance={exportNotice.guidance}
      action={
        <Button size="sm" variant="ghost" onPress={onDismissExportNotice}>
          Dismiss
        </Button>
      }
    />
  )
}

function renderWorkbenchExportModal(
  st: WorkbenchState,
  activeStack: StackSpec | undefined,
  onDownloadClassic: (spec: StackSpec, trustManifest?: StackTrustManifest) => void,
  onRender: () => void,
): RemixNode {
  if (!isWorkbenchOverlay(st.activeOverlay, 'export') || !activeStack) {
    return null
  }
  return (
    <ExportHandoffModal
      spec={activeStack}
      result={st.exportHandoff}
      warnings={st.exportWarnings}
      busy={st.exporting}
      onEnableTarget={(target) => enableTargetOnWorkbench(st, activeStack, target, onRender)}
      onRedownloadZip={(trustManifest) => onDownloadClassic(activeStack, trustManifest)}
      onDownloadJson={() => {
        const jsonOut = downloadStackJson(activeStack)
        st.exportHandoff = {
          kind: 'json',
          filename: jsonOut.filename,
          byteLength: jsonOut.byteLength,
          files: [],
          warnings: st.exportWarnings,
        }
        onRender()
      }}
      onClose={() => {
        st.activeOverlay = WORKBENCH_OVERLAY_NONE
        st.exportHandoff = undefined
        onRender()
      }}
    />
  )
}

function jumpToDesignSelection(
  st: WorkbenchState,
  selection: StackSelection,
  onRender: () => void,
): void {
  st.pendingDesignSelection = selection
  st.inspectMode = false
  st.creating = false
  st.activeMode = 'design'
  onRender()
}

function jumpToDesignBinding(st: WorkbenchState, bindingKey: string, onRender: () => void): void {
  jumpToDesignSelection(st, { kind: 'orchestration', key: bindingKey }, onRender)
}

function selectWorkbenchStack(st: WorkbenchState, value: string, onRender: () => void): void {
  st.selectedId = value
  st.missingStackId = undefined
  st.creating = false
  st.exportNotice = undefined
  const nextStack = st.catalog.find((item) => item.meta.id === value)
  resetRuntimeStateForStack(st, nextStack)
  saveDraftCatalog(st.catalog, st.selectedId)
  onRender()
}

function renderWorkbenchDirectAisModal(
  st: WorkbenchState,
  conn: ResolvedConnection,
  onRender: () => void,
): RemixNode {
  if (!isWorkbenchOverlay(st.activeOverlay, 'directAis')) {
    return null
  }
  const onSessionExpired = (expired?: DirectAisConnection) => {
    if (!shouldHandleDirectConnectionExpiry(st.directConnection, expired)) {
      return
    }
    st.activeOverlay = openWorkbenchOverlay('directAis')
    st.exportNotice = {
      tone: 'warning',
      headline: 'EnterpriseOne session expired (HTTP 444)',
      guidance: 'Re-authenticate to JD Edwards AIS to resume any unsent work.',
    }
    onRender()
  }
  return (
    <DirectAisConnectModal
      activeConnection={st.directConnection}
      devProxyActive={conn.isDevProxy === true}
      devProxyEnv={st.devStudioGateway?.environment ?? conn.enterpriseOne?.user.environment}
      onSessionExpired={onSessionExpired}
      onConnected={(connection) => {
        const sameScopeReauth = isSameDirectConnectionScope(st.directConnection, connection)
        st.directConnection = connection
        st.activeOverlay = WORKBENCH_OVERLAY_NONE
        st.offlineSandboxActive = false
        st.simulator = undefined
        if (!sameScopeReauth) {
          const safe = ensureLiveFriendlyDefault(st.catalog, st.selectedId)
          st.catalog = safe.catalog
          st.selectedId = safe.selectedId
          resetRuntimeStateForStack(
            st,
            st.catalog.find((s) => s.meta.id === st.selectedId),
          )
        }
        st.exportNotice = {
          tone: 'success',
          headline: `Connected to JD Edwards AIS (${connection.endpoint})`,
          guidance: `Signed in as ${connection.enterpriseOne.user.userId}. Live orchestrations, table reads and UDC lookups are active.`,
        }
        onRender()
      }}
      onDisconnect={() => {
        st.directConnection = undefined
        st.activeOverlay = WORKBENCH_OVERLAY_NONE
        st.simulator = undefined
        onRender()
      }}
      onClose={() => {
        st.activeOverlay = WORKBENCH_OVERLAY_NONE
        onRender()
      }}
    />
  )
}

function renderWorkbenchImportModal(st: WorkbenchState, onRender: () => void): RemixNode {
  if (!isWorkbenchOverlay(st.activeOverlay, 'import')) {
    return null
  }
  return (
    <ImportStackModal
      catalog={st.catalog}
      onReplace={(spec) => {
        st.activeOverlay = WORKBENCH_OVERLAY_NONE
        upsertCatalogStack(st, spec, false)
        st.activeMode = 'design'
        st.exportNotice = {
          tone: 'success',
          headline: `Imported ${spec.meta.title}`,
          guidance: 'Saved locally to your browser drafts and opened in Design mode.',
        }
        onRender()
      }}
      onImportCopy={(spec) => {
        st.activeOverlay = WORKBENCH_OVERLAY_NONE
        const copy = duplicateStackSpec(
          spec,
          st.catalog.map((s) => s.meta.id),
        )
        upsertCatalogStack(st, copy, false)
        st.activeMode = 'design'
        st.exportNotice = {
          tone: 'success',
          headline: `Imported copy "${copy.meta.title}"`,
          guidance: 'Kept the existing app untouched and opened the imported copy in Design mode.',
        }
        onRender()
      }}
      onClose={() => {
        st.activeOverlay = WORKBENCH_OVERLAY_NONE
        onRender()
      }}
    />
  )
}

async function openWorkbenchExportModal(
  st: WorkbenchState,
  spec: StackSpec,
  onRender: () => void,
): Promise<void> {
  st.exporting = true
  st.exportNotice = undefined
  onRender()
  const deepFindings = await lintStackSpecForPublishAsync(spec)
  st.exporting = false
  if (hasLintErrors(deepFindings)) {
    const firstErr = deepFindings.find((f) => f.severity === 'error')
    st.exportNotice = {
      tone: 'danger',
      headline: 'Fix preflight errors before exporting',
      guidance: firstErr
        ? `${firstErr.location}: ${firstErr.message}`
        : 'Resolve all preflight errors in Design mode first.',
    }
    onRender()
    return
  }
  st.exportWarnings = deepFindings.filter((f) => f.severity === 'warning')
  st.exportHandoff = undefined
  st.activeOverlay = openWorkbenchOverlay('export')
  onRender()
}

async function runWorkbenchExport(
  st: WorkbenchState,
  spec: StackSpec,
  onRender: () => void,
  trustManifest?: StackTrustManifest,
): Promise<void> {
  st.exporting = true
  onRender()
  const outcome = await exportStackArchive(spec, buildVersion, trustManifest)
  if (outcome.handoff !== undefined) {
    st.exportHandoff = outcome.handoff
    st.exportWarnings = outcome.handoff.warnings
  } else {
    st.exportNotice = outcome.notice
  }
  st.exporting = false
  onRender()
}

function studioShellPrefs(e1: EnterpriseOne | undefined) {
  return {
    dir: e1?.user.isRtl ? ('rtl' as const) : undefined,
    accessibilityMode: e1?.user.accessibilityMode,
    subtitle: resolveStudioSubtitle(e1),
  }
}

function resolveStudioSubtitle(e1: EnterpriseOne | undefined): string {
  const subtitle = 'Understand and build on your JD Edwards Orchestrations'
  const activeUdo = e1?.user.activePage?.omwObjectName
  return activeUdo ? `${subtitle} · UDO ${activeUdo}` : subtitle
}

function enableTargetOnWorkbench(
  st: WorkbenchState,
  activeStack: StackSpec | undefined,
  target: 'e1' | 'android' | 'ios' | 'ignition',
  onRender: () => void,
): void {
  if (activeStack === undefined) {
    return
  }
  const currentTargets = resolveStackTargets(activeStack)
  if (currentTargets.includes(target)) {
    return
  }
  const updated: StackSpec = {
    ...activeStack,
    meta: { ...activeStack.meta, targets: [...currentTargets, target] },
  }
  upsertCatalogStack(st, updated, false)
  onRender()
}

function addSampleIgnitionTagsToWorkbench(
  st: WorkbenchState,
  activeStack: StackSpec | undefined,
  onRender: () => void,
): void {
  if (activeStack === undefined) {
    return
  }
  const currentTargets = resolveStackTargets(activeStack)
  const nextTargets = currentTargets.includes('ignition')
    ? activeStack.meta.targets
    : [...currentTargets, 'ignition' as const]
  const updated: StackSpec = {
    ...activeStack,
    meta: { ...activeStack.meta, targets: nextTargets },
    tags: {
      ...activeStack.tags,
      lineRunning: {
        label: 'Line Running',
        mode: 'read',
        dataType: 'boolean',
        defaultPath: '[default]Line1/Running',
      },
      scaleWeightLb: {
        label: 'Checkweigher Weight (lb)',
        mode: 'read',
        dataType: 'number',
        defaultPath: '[default]Line1/ScaleWeightLb',
      },
      plcReleaseAck: {
        label: 'PLC Release Handshake',
        mode: 'write',
        dataType: 'boolean',
        defaultPath: '[default]Line1/ReleaseAck',
      },
    },
  }
  upsertCatalogStack(st, updated, false)
  st.ignitionTagBridge.setSnapshot(seedTagSnapshotFromSpec(updated))
  onRender()
}

/** Puts a one-field scan form at the top of the open card so the handheld preview can be scanned. */
function addScanFieldToWorkbench(
  st: WorkbenchState,
  activeStack: StackSpec | undefined,
  onRender: () => void,
): void {
  if (activeStack === undefined) {
    return
  }
  const cardId = st.activeRunCardId ?? activeStack.initialCard
  const blocks = activeStack.cards.flatMap((item) => collectBlocksInTree(item.blocks))
  const fieldIds = blocks.flatMap((block) =>
    block.kind === 'form' ? block.fields.map((field) => field.id) : [],
  )
  const scanForm: StackSpec['cards'][number]['blocks'][number] = {
    kind: 'form',
    id: createUniqueId('', 'scan-form', new Set(blocks.map((block) => block.id))),
    fields: [
      {
        id: createUniqueId('', 'scan-field', new Set(fieldIds)),
        kind: 'scan',
        label: 'Scan barcode',
        stateKey: 'scanInput',
      },
    ],
    actions: [],
  }
  const cards = activeStack.cards.map((item) =>
    item.id === cardId ? { ...item, blocks: [scanForm, ...item.blocks] } : item,
  )
  upsertCatalogStack(st, { ...activeStack, cards }, false)
  onRender()
}

function buildHandheldReadoutOptions(
  st: WorkbenchState,
  activeStack: StackSpec | undefined,
  onRender: () => void,
) {
  return {
    handheldClippedPx: st.handheldClippedPx,
    onHandheldClippedPx: (px: number) => {
      if (st.handheldClippedPx !== px) {
        st.handheldClippedPx = px
        onRender()
      }
    },
    handheldActivity: st.handheldActivity,
    onHandheldActivity: (activity: HandheldActivity) => {
      st.handheldActivity = activity
      onRender()
    },
    onAddHandheldScanField: () => addScanFieldToWorkbench(st, activeStack, onRender),
    handheldOfflineQueue: st.handheldOfflineQueue,
    handheldQueuedWrites: st.handheldQueuedWrites,
    onToggleHandheldOfflineQueue: () => {
      st.handheldOfflineQueue = !st.handheldOfflineQueue
      st.handheldQueuedWrites = 0
      onRender()
    },
    onQueueHandheldWrite: () => {
      st.handheldQueuedWrites += 1
      onRender()
    },
    onFlushHandheldQueue: () => {
      st.handheldQueuedWrites = 0
      onRender()
    },
  }
}

function buildDesignDeepLinkOptions(
  st: WorkbenchState,
  onRender: () => void,
  onRemixFromJde?: () => void,
) {
  return {
    initialDesignCardId: st.initialDesignCardId,
    initialDesignViewport: st.initialDesignViewport,
    initialDesignPanel: st.initialDesignPanel,
    initialDesignFocusMode: st.initialDesignFocusMode,
    missingStackId: st.missingStackId,
    remixBusy: st.remixBusy,
    remixError: st.remixError,
    onRemixFromJde,
    onDismissMissingStack: () => {
      st.missingStackId = undefined
      st.remixError = undefined
      onRender()
    },
    onStartCreateFromMissing: () => {
      st.missingStackId = undefined
      st.creating = true
      onRender()
    },
    onOpenImportFromMissing: () => {
      st.activeOverlay = openWorkbenchOverlay('import')
      onRender()
    },
  }
}

function resolveWorkbenchSimulator(st: WorkbenchState, e1: EnterpriseOne): SimulatorConfig {
  if (st.simulator !== undefined) {
    return st.simulator
  }
  return st.initialSimNetwork
    ? { ...defaultSimulatorConfig(e1), network: st.initialSimNetwork }
    : defaultSimulatorConfig(e1)
}

function buildRunDebugOptions(st: WorkbenchState, onRender: () => void) {
  return {
    traces: st.runTraces,
    liveState: st.liveState,
    stateDiffs: st.stateDiffs,
    stateOverrideCommand: st.stateOverrideCommand,
    activeRunCardId: st.activeRunCardId,
    onOverrideStateKey: (key: string, value: string) => {
      st.stateOverrideCommand = { seq: (st.stateOverrideCommand?.seq ?? 0) + 1, key, value }
      onRender()
    },
  }
}

/** The sample Orchestrations keep their sample apps, even in a workspace saved without them. */
function stacksForOrchestrator(st: WorkbenchState): readonly StackSpec[] {
  if (st.studioClient.mode !== 'offline') {
    return st.catalog
  }
  const saved = new Set(st.catalog.map((stack) => stack.meta.id))
  const missing = SAMPLE_STACKS.filter((stack) => !saved.has(stack.meta.id))
  return missing.length === 0 ? st.catalog : [...st.catalog, ...missing]
}

function buildOrchestratorHopOptions(
  st: WorkbenchState,
  activeStack: StackSpec | undefined,
  onRender: () => void,
) {
  const orchestratorStacks = stacksForOrchestrator(st)
  return {
    orchestratorStacks,
    initialOrchestratorTab: st.initialOrchestratorTab,
    onOpenStackInDesign: (stackId: string) => {
      const opened = orchestratorStacks.find((stack) => stack.meta.id === stackId)
      if (opened !== undefined && !st.catalog.includes(opened)) {
        st.catalog = [...st.catalog, opened]
      }
      st.selectedId = stackId
      st.creating = false
      st.activeMode = 'design'
      onRender()
    },
    onOpenInOrchestrator: (orchName: string) => {
      st.focusOrchestrationName = orchName
      st.returnToStackId = activeStack?.meta.id
      st.orchestratorMounted = true
      st.creating = false
      st.activeMode = 'orchestrator'
      onRender()
    },
    focusOrchestrationName: st.focusOrchestrationName,
    returnStackTitle: st.returnToStackId
      ? st.catalog.find((s) => s.meta.id === st.returnToStackId)?.meta.title
      : undefined,
    onReturnToStack: st.returnToStackId
      ? () => {
          if (st.returnToStackId) {
            st.selectedId = st.returnToStackId
          }
          st.returnToStackId = undefined
          st.activeMode = 'design'
          onRender()
        }
      : undefined,
  }
}

const downloadGoldenFixture: ActiveViewOptions['onCaptureGoldenFixture'] = (_fixture, file) => {
  try {
    triggerDownload(file.filename, file.bytes, 'application/json')
    return { ok: true, detail: `Started the download of ${file.filename}.` }
  } catch {
    return { ok: false, detail: 'Allow file downloads in your browser and try exporting again.' }
  }
}

function startRemixPublishedStack(
  st: WorkbenchState,
  e1: EnterpriseOne,
  onRender: () => void,
): void {
  const targetId = st.missingStackId
  if (!targetId || st.remixBusy) {
    return
  }
  st.remixBusy = true
  st.remixError = undefined
  onRender()
  void loadPublishedStackForRemix({ enterpriseOne: e1, stackId: targetId })
    .then((res) => {
      if (res.ok) {
        st.missingStackId = undefined
        st.remixError = undefined
        const exists = st.catalog.some((item) => item.meta.id === res.spec.meta.id)
        st.catalog = exists
          ? st.catalog.map((item) => (item.meta.id === res.spec.meta.id ? res.spec : item))
          : [...st.catalog, res.spec]
        st.selectedId = res.spec.meta.id
        resetRuntimeStateForStack(st, res.spec)
        saveDraftCatalog(st.catalog, st.selectedId)
      } else {
        st.remixError = res.error
      }
    })
    .catch((caught: unknown) => {
      st.remixError =
        caught instanceof Error ? caught.message : 'Could not load published app from JD Edwards.'
    })
    .finally(() => {
      st.remixBusy = false
      onRender()
    })
}

function buildActiveViewOptions(
  st: WorkbenchState,
  activeStack: StackSpec | undefined,
  e1: EnterpriseOne,
  conn: ResolvedConnection,
  stackActions: StackLifecycleActions,
  onRender: () => void,
): ActiveViewOptions {
  const { isOfflineMock } = conn
  const studio = resolveStudioClients(st, isOfflineMock, onRender)
  const onRemixFromJde = st.missingStackId
    ? () => startRemixPublishedStack(st, e1, onRender)
    : undefined
  return {
    creating: st.creating,
    mode: st.activeMode,
    orchestratorMounted: st.orchestratorMounted,
    runMounted: st.runMounted,
    catalog: st.catalog,
    catalogIds: st.catalog.map((item) => item.meta.id),
    activeStack,
    e1,
    isOfflineMock,
    directAisConnected: isDirectAisConnected(st, conn),
    studioClient: studio.readClient,
    studioWriteClient: studio.writeClient,
    studioDebugSession: studio.debugSession,
    simulator: resolveWorkbenchSimulator(st, e1),
    ...buildRunDebugOptions(st, onRender),
    pendingDesignSelection: st.pendingDesignSelection,
    ...buildDesignDeepLinkOptions(st, onRender, onRemixFromJde),
    inspectMode: st.inspectMode,
    previewMode: st.previewMode,
    ignitionTagBridge: st.ignitionTagBridge,
    ignitionGatewayConnected: st.ignitionGatewayConnected,
    ignitionPerspectiveDark: st.ignitionPerspectiveDark,
    ignitionReauthOpen: isWorkbenchOverlay(st.activeOverlay, 'ignitionReauth'),
    ...buildHandheldReadoutOptions(st, activeStack, onRender),
    simScanDraft: st.simScanDraft,
    simulatedScan: st.simulatedScan,
    ...buildOrchestratorHopOptions(st, activeStack, onRender),
    onCreateStackFromOrchestration: (doc) => {
      const next = createStackSpecFromOrchestration(
        doc,
        st.catalog.map((item) => item.meta.id),
      )
      upsertCatalogStack(st, next, false)
      st.activeMode = 'design'
      st.exportNotice = {
        tone: 'success',
        headline: `Created app "${next.meta.title}" from ${doc.omwObjectName}`,
        guidance: 'Review the generated card and bindings in Design mode.',
      }
      onRender()
    },
    onCaptureGoldenFixture: downloadGoldenFixture,
    onSetPreviewMode: (mode) => {
      st.previewMode = mode
      if (mode === 'ignition' && activeStack !== undefined) {
        st.ignitionTagBridge.setSnapshot(seedTagSnapshotFromSpec(activeStack))
      }
      onRender()
    },
    onToggleIgnitionGateway: () => {
      st.ignitionGatewayConnected = !st.ignitionGatewayConnected
      onRender()
    },
    onToggleIgnitionDark: () => {
      st.ignitionPerspectiveDark = !st.ignitionPerspectiveDark
      onRender()
    },
    onToggleIgnitionReauth: () => {
      st.activeOverlay = toggleWorkbenchOverlay(st.activeOverlay, 'ignitionReauth')
      onRender()
    },
    onResetIgnitionTags: () => {
      if (activeStack !== undefined) {
        st.ignitionTagBridge.setSnapshot(seedTagSnapshotFromSpec(activeStack))
      }
      onRender()
    },
    onAddSampleIgnitionTags: () => addSampleIgnitionTagsToWorkbench(st, activeStack, onRender),
    onEnableTarget: (target) => enableTargetOnWorkbench(st, activeStack, target, onRender),
    onSimScanDraftChange: (value) => {
      st.simScanDraft = value
      onRender()
    },
    onSimulateScan: (value) => {
      const clean = value.trim()
      if (clean === '') {
        return
      }
      st.simScanDraft = clean
      st.simulatedScan = { seq: (st.simulatedScan?.seq ?? 0) + 1, value: clean }
      onRender()
    },
    onToggleInspectMode: () => {
      st.inspectMode = !st.inspectMode
      onRender()
    },
    onConnectAis: () => {
      st.activeOverlay = openWorkbenchOverlay('directAis')
      onRender()
    },
    onInspectTarget: (selection) => jumpToDesignSelection(st, selection, onRender),
    onFixBindingInDesign: (bindingKey) => jumpToDesignBinding(st, bindingKey, onRender),
    onLiveStateChange: (snap) => {
      const diffs = computeStateDiff(st.liveState, snap.state)
      if (diffs.length > 0) {
        st.stateDiffs = diffs
      }
      st.liveState = snap.state
      st.activeRunCardId = snap.cardId
      onRender()
    },
    onRecordTrace: (trace) => {
      st.runTraces = [trace, ...st.runTraces].slice(0, 25)
      onRender()
    },
    onClearTraces: () => {
      st.runTraces = []
      onRender()
    },
    onSimulatorChange: (next) => {
      st.simulator = next
      onRender()
    },
    onSimulatorReset: () => {
      st.simulator = defaultSimulatorConfig(e1)
      onRender()
    },
    onCancelCreate: () => {
      st.creating = false
      onRender()
    },
    onImportJson: stackActions.onImportJson,
    onSelectOrInsert: (next) => {
      upsertCatalogStack(st, next, true)
      onRender()
    },
    onUpdateInPlace: (next) => {
      upsertCatalogStack(st, next, false)
      onRender()
    },
    stackActions,
  }
}

function renderWorkbenchGovernanceModals(
  st: WorkbenchState,
  activeStack: StackSpec | undefined,
  e1: EnterpriseOne,
  onRender: () => void,
): RemixNode {
  return (
    <>
      {isWorkbenchOverlay(st.activeOverlay, 'health') ? (
        <JdeSetupHealthModal
          enterpriseOne={e1}
          onClose={() => {
            st.activeOverlay = WORKBENCH_OVERLAY_NONE
            onRender()
          }}
          onConnect={() => {
            st.activeOverlay = openWorkbenchOverlay('directAis')
            onRender()
          }}
        />
      ) : null}
      {isWorkbenchOverlay(st.activeOverlay, 'promotion') && activeStack !== undefined ? (
        <PromotionWizardModal
          spec={activeStack}
          enterpriseOne={e1}
          trustManifest={readBootTrustManifest()}
          onClose={() => {
            st.activeOverlay = WORKBENCH_OVERLAY_NONE
            onRender()
          }}
        />
      ) : null}
      {isWorkbenchOverlay(st.activeOverlay, 'ignitionReauth') ? (
        <ModalDialog
          title="JD Edwards session expired (Simulated 444)"
          onCancel={() => {
            st.activeOverlay = WORKBENCH_OVERLAY_NONE
            onRender()
          }}
          footer={
            <>
              <Button
                variant="secondary"
                onPress={() => {
                  st.activeOverlay = WORKBENCH_OVERLAY_NONE
                  onRender()
                }}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                onPress={() => {
                  st.activeOverlay = WORKBENCH_OVERLAY_NONE
                  onRender()
                }}
              >
                Sign in &amp; resume
              </Button>
            </>
          }
        >
          <div mix={simReauthForm} data-ignition-reauth-sim="true">
            <Banner
              tone="warning"
              headline="Simulated HTTP 444 AIS token expiry"
              guidance="Your active StackSession and unsaved HMI entries remain mounted while the operator re-authenticates."
            />
            <TextField
              id="sim-ign-reauth-user"
              label="JD Edwards User ID"
              value={e1.user.userId}
              onChange={() => undefined}
            />
            <TextField
              id="sim-ign-reauth-pass"
              label="Password"
              type="password"
              value=""
              placeholder="Enter password to refresh Gateway session"
              onChange={() => undefined}
            />
          </div>
        </ModalDialog>
      ) : null}
    </>
  )
}

/** True once Studio holds its own AIS connection, which is when the toolbar stops offering Connect AIS. */
function isDirectAisConnected(st: WorkbenchState, conn: ResolvedConnection): boolean {
  return st.directConnection !== undefined || conn.isDevProxy === true
}

function canToggleDevSandbox(st: WorkbenchState, hasProvidedHost: boolean): boolean {
  return (
    st.directConnection === undefined &&
    !hasProvidedHost &&
    findHost() === undefined &&
    import.meta.env.DEV &&
    config.aisProxyPath !== undefined
  )
}

function toggleDevSandbox(st: WorkbenchState, onRender: () => void): void {
  st.offlineSandboxActive = !st.offlineSandboxActive
  st.simulator = undefined
  st.runTraces = []
  st.liveState = undefined
  onRender()
}

function renderWorkbenchConnectedBody(options: {
  readonly st: WorkbenchState
  readonly conn: ResolvedConnection
  readonly e1: EnterpriseOne
  readonly activeStack: StackSpec | undefined
  readonly canExport: boolean
  readonly hasProvidedHost: boolean
  readonly stackActions: StackLifecycleActions
  readonly handleOpenExport: (spec: StackSpec) => Promise<void>
  readonly handleExport: (spec: StackSpec, trustManifest?: StackTrustManifest) => Promise<void>
  readonly onModeChange?: ((mode: WorkbenchMode) => void) | undefined
  readonly onRender: () => void
}): RemixNode {
  const {
    st,
    conn,
    e1,
    activeStack,
    canExport,
    hasProvidedHost,
    stackActions,
    handleOpenExport,
    handleExport,
    onModeChange,
    onRender,
  } = options
  const liveEnvLabel =
    st.directConnection?.enterpriseOne.user.environment ??
    st.devStudioGateway?.environment ??
    e1.user.environment ??
    'AIS'
  return (
    <div
      mix={[
        shellGrid,
        !st.creating && st.activeMode === 'orchestrator' ? shellGridFill : undefined,
      ]}
    >
      {renderWorkbenchNotices(st.exportNotice, () => {
        st.exportNotice = undefined
        onRender()
      })}
      {renderWorkbenchToolbar({
        catalog: st.catalog,
        selectedId: st.selectedId,
        mode: st.activeMode,
        creating: st.creating,
        missingStack: st.missingStackId !== undefined,
        canExport,
        exporting: st.exporting,
        directAisConnected: isDirectAisConnected(st, conn),
        isOfflineMock: conn.isOfflineMock,
        liveEnvLabel,
        canToggleSandbox: canToggleDevSandbox(st, hasProvidedHost),
        onToggleSandbox: () => toggleDevSandbox(st, onRender),
        onSelectStack: (value) => selectWorkbenchStack(st, value, onRender),
        onStartCreate: () => {
          st.creating = true
          onRender()
        },
        onOpenImport: () => {
          st.activeOverlay = openWorkbenchOverlay('import')
          onRender()
        },
        onOpenDirectAis: () => {
          st.activeOverlay = openWorkbenchOverlay('directAis')
          onRender()
        },
        onOpenHealthCheck: () => {
          st.activeOverlay = openWorkbenchOverlay('health')
          onRender()
        },
        onOpenPromotion: () => {
          st.activeOverlay = openWorkbenchOverlay('promotion')
          onRender()
        },
        onSelectMode: (mode) => {
          st.creating = false
          st.activeMode = mode
          if (mode === 'orchestrator') {
            st.orchestratorMounted = true
          } else if (mode === 'run') {
            st.runMounted = true
          }
          onModeChange?.(mode)
          onRender()
        },
        onExport: () => {
          if (activeStack !== undefined) {
            void handleOpenExport(activeStack)
          }
        },
      })}
      {renderActiveView(buildActiveViewOptions(st, activeStack, e1, conn, stackActions, onRender))}
      {renderWorkbenchExportModal(
        st,
        activeStack,
        (s, trustManifest) => void handleExport(s, trustManifest),
        onRender,
      )}
      {renderWorkbenchImportModal(st, onRender)}
      {renderWorkbenchDirectAisModal(st, conn, onRender)}
      {renderWorkbenchGovernanceModals(st, activeStack, e1, onRender)}
    </div>
  )
}

interface RoutePropTracker {
  mode: WorkbenchMode | undefined
  preview: StagePreviewMode | undefined
  stackId: string | undefined
}

function syncControlledRouteProps(
  st: WorkbenchState,
  props: StacksWorkbenchAppProps,
  tracker: RoutePropTracker,
): void {
  if (props.initialMode !== tracker.mode) {
    tracker.mode = props.initialMode
    const nextMode = props.initialMode ?? 'run'
    st.creating = false
    st.activeMode = nextMode
    if (nextMode === 'orchestrator') {
      st.orchestratorMounted = true
    }
  }
  if (props.initialPreview !== tracker.preview) {
    tracker.preview = props.initialPreview
    st.previewMode = props.initialPreview ?? 'desktop'
  }
  if (props.initialStackId !== tracker.stackId) {
    tracker.stackId = props.initialStackId
    if (
      props.initialStackId !== undefined &&
      st.catalog.some((item) => item.meta.id === props.initialStackId)
    ) {
      st.selectedId = props.initialStackId
    }
  }
}

/** E1 Stacks Classic Page: runs standalone when baked via `./stack.js`, or as the full Workbench. */
export function StacksWorkbenchApp(handle: Handle<StacksWorkbenchAppProps>) {
  const st = createWorkbenchState({
    hasProvidedHost: handle.props.enterpriseOne !== undefined,
    defaultOfflineSandbox: handle.props.defaultOfflineSandbox === true,
    initialMode: handle.props.initialMode,
    initialPreview: handle.props.initialPreview,
    initialStackId: handle.props.initialStackId,
  })
  let localTheme: ThemeMode = readInitialThemeFromUrl() ?? readSavedTheme()
  const routeTracker: RoutePropTracker = {
    mode: handle.props.initialMode,
    preview: handle.props.initialPreview,
    stackId: handle.props.initialStackId,
  }
  const onRender = () => requestRender(handle)
  if (handle.props.bakedSpec === undefined && readBakedStack().kind === 'unbaked') {
    probeDevStudioGateway(st, onRender)
  }
  const unsubIgnitionTags = st.ignitionTagBridge.subscribe(onRender)
  handle.signal.addEventListener('abort', unsubIgnitionTags, { once: true })
  const toggleLocalTheme = () => {
    localTheme = nextThemeMode(localTheme)
    saveTheme(localTheme)
    onRender()
  }
  const handleOpenExport = (spec: StackSpec) => openWorkbenchExportModal(st, spec, onRender)
  const handleExport = (spec: StackSpec, trustManifest?: StackTrustManifest) =>
    runWorkbenchExport(st, spec, onRender, trustManifest)

  function resolveConnection(): ResolvedConnection {
    if (st.directConnection !== undefined) {
      return { enterpriseOne: st.directConnection.enterpriseOne, isOfflineMock: false }
    }
    const provided = handle.props.enterpriseOne
    if (provided !== undefined) {
      return { enterpriseOne: provided, isOfflineMock: false }
    }
    if (st.offlineSandboxActive) {
      st.offlineHost ??= createOfflineEnterpriseOne(config.devUserId)
      return { enterpriseOne: st.offlineHost, isOfflineMock: true }
    }
    st.fallback ??= tryConnectEnterpriseOne()
    return st.fallback
  }

  let bakedEntitlements: readonly string[] | undefined
  let bakedEntitlementsRequested = false

  function maybeHydrateBakedEntitlements(conn: ResolvedConnection): void {
    const e1 = conn.enterpriseOne
    if (bakedEntitlementsRequested || conn.isOfflineMock || e1 === undefined) {
      return
    }
    bakedEntitlementsRequested = true
    void loadJdeUserEntitlements(e1.client, e1.user.userId)
      .then((list) => {
        if (!handle.signal.aborted && list.length > 0) {
          bakedEntitlements = list
          onRender()
        }
      })
      .catch(() => {
        // Fallback to session roles in operatingContext when F95921/F00950 is unavailable.
      })
  }

  return () => {
    syncControlledRouteProps(st, handle.props, routeTracker)
    const activeTheme = handle.props.theme ?? localTheme
    const activeToggleTheme = handle.props.onToggleTheme ?? toggleLocalTheme
    const bakedBoot = resolveBakedStackBoot(handle.props.bakedSpec)
    if (bakedBoot.kind === 'ready') {
      maybeHydrateBakedEntitlements(resolveConnection())
    }
    const bakedNode = renderBakedBoot(
      bakedBoot,
      resolveConnection,
      activeTheme,
      activeToggleTheme,
      bakedEntitlements,
    )
    if (bakedNode !== undefined) {
      return bakedNode
    }
    const conn = resolveConnection()
    const e1 = conn.enterpriseOne
    const activeStack = st.catalog.find((item) => item.meta.id === st.selectedId) ?? st.catalog[0]
    const canExport =
      activeStack !== undefined && !hasLintErrors(lintStackSpecForPublish(activeStack))
    const stackActions = buildLifecycleActions(st, activeStack, e1, onRender)
    const shellPrefs = studioShellPrefs(e1)
    const pageHeader = handle.props.header ?? (
      <PageHeader
        title="Rondo Studio"
        subtitle={shellPrefs.subtitle}
        version={buildVersion}
        user={e1?.user}
        theme={activeTheme}
        compact
        onToggleTheme={activeToggleTheme}
      />
    )
    return (
      <PageShell
        theme={activeTheme}
        compact
        fullHeight
        dir={shellPrefs.dir}
        accessibilityMode={shellPrefs.accessibilityMode}
        header={pageHeader}
      >
        {conn.error || e1 === undefined ? (
          <>
            {renderStandaloneConnectScreen({
              message:
                conn.error ??
                'Connect directly to a JD Edwards EnterpriseOne AIS server or launch the offline sandbox to build E1 Classic Pages and Android handheld apps.',
              onConnectAis: () => {
                st.activeOverlay = openWorkbenchOverlay('directAis')
                onRender()
              },
              onStartOffline: () => {
                st.offlineSandboxActive = true
                onRender()
              },
            })}
            {renderWorkbenchDirectAisModal(st, conn, onRender)}
          </>
        ) : (
          renderWorkbenchConnectedBody({
            st,
            conn,
            e1,
            activeStack,
            canExport,
            hasProvidedHost: handle.props.enterpriseOne !== undefined,
            stackActions,
            handleOpenExport,
            handleExport,
            onModeChange: handle.props.onModeChange,
            onRender,
          })
        )}
      </PageShell>
    )
  }
}

const shellGrid = css({
  display: 'flex',
  flexDirection: 'column',
  flex: '1 0 auto',
  gap: '10px',
  minWidth: 0,
})
const shellGridFill = css({ flex: '1 1 auto', minHeight: 0, overflow: 'hidden' })
const orchKeepalive = css({
  flexDirection: 'column',
  flex: '1 1 auto',
  minHeight: 0,
  overflow: 'hidden',
})
const cafeOneBar = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '6px 12px',
  borderRadius: '6px',
  background: color.brandTint,
  border: `1px solid ${color.brand}`,
})
const cafeOneBarText = css({
  display: 'inline-flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
  fontSize: typeScale.xs,
  color: color.text,
})
const cafeOneBarCode = css({
  padding: '1px 6px',
  borderRadius: '4px',
  background: color.surface,
  fontSize: typeScale.xxs,
})
const cafeOneStageFrame = css({
  width: '100%',
  maxWidth: '640px',
  margin: '0 auto',
  padding: '14px',
  borderRadius: '8px',
  border: `1px dashed ${color.brand}`,
  background: color.surface,
  boxSizing: 'border-box',
})
const toolbar = css({
  padding: '5px 10px',
  '@media print': { display: 'none' },
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto auto',
  gap: '6px 10px',
  alignItems: 'center',
  '@media (max-width: 1439px)': { columnGap: '8px' },
  '@media (max-width: 1180px)': {
    display: 'flex',
    flexWrap: 'nowrap',
    justifyContent: 'space-between',
    gap: '6px',
  },
  '@media (max-width: 920px)': {
    flexWrap: 'wrap',
  },
})
const wideOnlyBtn = css({
  display: 'inline-flex',
  '@media (max-width: 1180px)': {
    display: 'none',
  },
})
const narrowOverflowMenu = css({
  display: 'none',
  position: 'relative',
  '@media (max-width: 1180px)': {
    display: 'inline-block',
  },
})
const narrowOverflowTrigger = css({
  listStyle: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  height: '28px',
  padding: '0 8px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.text,
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  '&::-webkit-details-marker': { display: 'none' },
})
const narrowOverflowPop = css({
  position: 'absolute',
  right: 0,
  top: 'calc(100% + 4px)',
  zIndex: zIndex.dropdown,
  minWidth: '170px',
  padding: '6px',
  borderRadius: '8px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.md,
  display: 'grid',
  gap: '4px',
})
const toolbarLeft = css({
  display: 'flex',
  alignItems: 'center',
  minWidth: 0,
  maxWidth: '100%',
  width: '100%',
  justifySelf: 'start',
  '@media (max-width: 1180px)': {
    width: 'auto',
    flex: '1 1 240px',
  },
})
const toolbarRight = css({
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: '4px',
  justifySelf: 'end',
  minWidth: 0,
})
const envSwitchGroup = css({
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  gap: '2px',
})
const envSegBtn = css({
  appearance: 'none',
  margin: 0,
  height: '26px',
  padding: '0 9px',
  borderRadius: '4px',
  border: '1px solid transparent',
  background: 'transparent',
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  '&:hover': { color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const envSingleBtn = css({
  appearance: 'none',
  margin: 0,
  height: '30px',
  padding: '0 10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const envSegSandboxActive = css({
  background: color.surface,
  color: color.text,
  borderColor: color.borderStrong,
  boxShadow: elevation.xs,
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-1px',
    borderColor: 'Highlight',
  },
})
const envSegLiveActive = css({
  background: color.warningTint,
  color: color.warning,
  borderColor: color.warning,
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-1px',
    borderColor: 'Highlight',
  },
})
const envSegDot = css({
  width: '6px',
  height: '6px',
  borderRadius: '999px',
  background: color.textSecondary,
  flexShrink: 0,
  '@media (forced-colors: active)': {
    background: 'CanvasText',
    border: '1px solid CanvasText',
  },
})
const envSegDotLive = css({
  background: color.warning,
  '@media (forced-colors: active)': {
    background: 'Highlight',
    border: '1px solid Highlight',
  },
})
const docGroup = css({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  flex: '1 1 auto',
  minWidth: 0,
  maxWidth: '100%',
})
const orchToolbarBrand = css({
  display: 'flex',
  alignItems: 'baseline',
  gap: '8px',
  minWidth: 0,
})
const orchToolbarTitle = css({
  fontSize: typeScale.sm,
  fontWeight: 700,
  color: color.text,
  whiteSpace: 'nowrap',
})
const orchToolbarSub = css({
  fontSize: typeScale.xs,
  fontWeight: 500,
  color: color.textSecondary,
  whiteSpace: 'nowrap',
  '@media (max-width: 640px)': { display: 'none' },
})
const pickerWrap = css({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  flex: '1 1 216px',
  minWidth: 0,
  maxWidth: '380px',
  '@media (max-width: 1180px)': {
    flex: '1 1 260px',
    minWidth: '180px',
  },
})
// Under 1440px the app name needs the room: the picker drops its caption, and Import and Health keep their icons.
const ROOMY_ONLY = '@media (max-width: 1439px)'
const roomyLabel = css({ [ROOMY_ONLY]: { display: 'none' } })
const pickerLabel = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.textSecondary,
  flexShrink: 0,
  [ROOMY_ONLY]: { display: 'none' },
})
const createHeader = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
})
const stackActionRow = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
} as const
const createActions = css({ ...stackActionRow, justifyContent: 'center' })
const missingStackActions = css({ ...stackActionRow, justifyContent: 'flex-start' })
const tabStrip = css({
  display: 'inline-flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: '2px',
  padding: '3px',
  borderRadius: '7px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  flexShrink: 1,
  minWidth: 0,
  maxWidth: '100%',
  overflowX: 'auto',
  scrollbarWidth: 'none',
  '&::-webkit-scrollbar': { display: 'none' },
  // Text-only tabs on a narrow bar leave the app picker room for a long app name.
  '@media (max-width: 1180px)': { '& svg': { display: 'none' } },
})
const tabButtonInactive = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '4px 10px',
  borderRadius: '5px',
  border: '1px solid transparent',
  background: 'transparent',
  fontFamily: 'inherit',
  fontSize: typeScale.sm,
  fontWeight: 500,
  color: color.textSecondary,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  transition: 'background-color 120ms ease, color 120ms ease',
  '&:hover': { background: color.surface, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  [ROOMY_ONLY]: { padding: '4px 8px' },
  '@media (max-width: 1180px)': {
    padding: '4px 5px',
    gap: '4px',
    fontSize: typeScale.xs,
  },
})
const tabButtonSubtle = css({
  fontSize: typeScale.xs,
})
const tabButtonActive = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '4px 10px',
  borderRadius: '5px',
  border: '1px solid transparent',
  background: color.brandTint,
  fontFamily: 'inherit',
  fontSize: typeScale.sm,
  fontWeight: 700,
  color: color.brand,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  boxShadow: elevation.xs,
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  [ROOMY_ONLY]: { padding: '4px 8px' },
  '@media (max-width: 1180px)': {
    padding: '4px 5px',
    gap: '4px',
    fontSize: typeScale.xs,
  },
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-1px',
    color: 'Highlight',
  },
})
const stageWrap = css({ display: 'grid', gap: '12px', minWidth: 0 })
const stageHeaderRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: '8px 12px',
})
const stageHeader = css({ display: 'grid', gap: '2px', minWidth: 0 })
const stageTitle = css({ margin: 0, fontSize: typeScale.lg, fontWeight: 600, color: color.text })
const stageDesc = css({
  margin: 0,
  fontSize: typeScale.sm,
  color: color.textSecondary,
  lineHeight: 1.45,
})
const viewportSwitchRow = css({ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 })
const targetBadgeText = css({ fontSize: typeScale.xs, color: color.textSecondary })
const handheldWorkspaceGrid = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'flex-start',
  justifyContent: 'center',
  gap: '20px',
  padding: '4px 0 12px',
})
const handheldSidePanel = css({
  width: '300px',
  maxWidth: '100%',
  display: 'grid',
  gap: '10px',
  padding: '12px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  boxShadow: elevation.xs,
})
const handheldPanelTitle = css({
  fontSize: typeScale.sm,
  fontWeight: 700,
  color: color.text,
})
const handheldBarTop = css({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: '8px',
})
const handheldNoScanRow = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center' })
const handheldScanStack = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  gap: '6px',
  alignItems: 'center',
})
const handheldPresetGrid = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px',
})
const handheldFaultCol = css({
  display: 'grid',
  gap: '6px',
  paddingTop: '8px',
  borderTop: `1px solid ${color.border}`,
})
const deviceStackTitle = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  fontSize: typeScale.sm,
  fontWeight: 700,
  color: color.text,
  paddingBottom: '4px',
  marginBottom: '4px',
  borderBottom: `1px solid ${color.border}`,
})
const handheldStageOuter = css({
  display: 'flex',
  justifyContent: 'center',
  padding: '4px 0 12px',
})
const previewTargetWarnBox = css({
  display: 'grid',
  gap: '6px',
  padding: '8px',
  borderRadius: '6px',
  border: `1px solid ${color.warning}`,
  background: color.warningTint,
})
const handheldDeviceBezel = css({
  width: '348px',
  maxWidth: '100%',
  borderRadius: '18px',
  padding: '10px 12px 14px',
  background: darkTokens['core.bg.body'],
  boxShadow: elevation.lg,
  display: 'grid',
  gap: '8px',
})
const handheldDeviceStatus = css({
  display: 'flex',
  justifyContent: 'space-between',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  letterSpacing: '0.04em',
  color: color.headerMuted,
  padding: '0 4px',
})
const handheldScaleViewport = css({
  width: '324px',
  height: '576px',
  overflow: 'hidden',
  borderRadius: '10px',
})
const handheldDeviceScreen = css({
  width: '360px',
  height: '640px',
  transform: 'scale(0.9)',
  transformOrigin: 'top left',
  overflowX: 'hidden',
  overflowY: 'auto',
  containerType: 'inline-size',
  borderRadius: '10px',
  background: color.page,
  padding: '10px',
  boxSizing: 'border-box',
  // Dialogs open in the top layer, outside the bezel: hold them to the device's width.
  '& dialog': { maxWidth: '340px' },
})
const ignitionDeviceBezel = css({
  width: '894px',
  maxWidth: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
  borderRadius: '14px',
  padding: '8px 12px 12px',
  background: darkTokens['core.bg.body'],
  boxShadow: elevation.xl,
  display: 'grid',
  gap: '6px',
})
const ignitionScaleViewport = css({
  width: '870px',
  maxWidth: '100%',
  height: '544px',
  overflow: 'hidden',
  borderRadius: '8px',
})
const ignitionDeviceScreen = css({
  width: '1280px',
  height: '800px',
  transform: 'scale(0.68)',
  transformOrigin: 'top left',
  overflowY: 'auto',
  borderRadius: '8px',
  background: color.page,
  padding: '12px',
  boxSizing: 'border-box',
})
// Sits on the title row and overhangs it by 2px each way, so the notice adds no height to the 640px screen.
const offlineQueueNotice = css({
  display: 'inline-flex',
  flexShrink: 0,
  margin: '-2px 0',
})
const deviceOfflineStatement = css({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  margin: 0,
  padding: '3px 8px',
  borderRadius: '6px',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  background: color.warningTint,
  color: color.text,
})
const simReauthForm = css({
  display: 'grid',
  gap: '10px',
})
