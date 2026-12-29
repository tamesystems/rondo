import {
  type CanvasViewportMode,
  studioShell,
  togglePill,
  togglePillActive,
} from './visual-studio-styles.ts'
import { on, type Handle, type RemixNode } from 'remix/component'
import { type EnterpriseOne } from '@tamesystems/rondo-host'
import {
  createReadOnlyHostMembrane,
  detectReplyShape,
  evaluateExpr,
  invokeQuery,
  isOfflineMockEnterpriseOne,
  lintStackSpec,
  readPath,
  VERIFIED_READ_ONLY_ORCHESTRATIONS,
  type EvalContext,
  type InvokeQueryResult,
  type StackAction,
  type StackCard,
  type StackPatch,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import { Icon, requestRender, type IconName } from '@tamesystems/rondo-ui'
import { openAddOrchOverlay, type StudioActiveOverlay } from './studio-overlay.ts'
import {
  applyStudioPatch,
  commitStudioSpec,
  createInitialStudioState,
  dismissStudioMoveMenu,
  dismissStudioPopovers,
  jumpStudioHistory,
  openStudioOverlay,
  runDuplicateAction,
  stepStudioHistory,
  syncScriptLint,
  syncStudioState,
  type VisualStudioProps,
} from './visual-studio-state.ts'
import {
  createStudioMoveKeyHandler,
  handleStudioContextMenu,
  openStudioMoveMenuAtAnchor,
  renderStudioMoveOverlay,
} from './visual-studio-drag-menus.tsx'
import {
  bindStudioShortcuts,
  renderStudioOverlays,
  renderStudioTopBar,
} from './visual-studio-overlays.tsx'
import {
  applyInitialStudioPanel,
  bindResponsiveOutline,
  createMetadataFacadeHolder,
  isAisSessionLive,
  renderConnectedWorkspace,
  renderUndoToast,
  resolveStudioViewSpec,
} from './visual-studio-workspace.tsx'

export type { StudioInitialPanel } from './studio-overlay.ts'
export type { CanvasViewportMode }

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function previewQueryOrchestrationNames(spec: StackSpec): ReadonlySet<string> {
  const bindings = Object.values(spec.orchestrations)
  const mutations = new Set(bindings.filter((b) => b.mode === 'mutation').map((b) => b.name))
  return new Set(
    bindings.filter((b) => b.mode === 'query' && !mutations.has(b.name)).map((b) => b.name),
  )
}

export function createReadOnlyPreviewHost(
  base: EnterpriseOne,
  spec: StackSpec,
  verifiedReadOnlyOrchestrations?: ReadonlySet<string>,
): EnterpriseOne {
  const specQueryNames = previewQueryOrchestrationNames(spec)
  // On live EnterpriseOne hosts, NEVER trust an editable StackSpec's `mode: 'query'` flag to
  // POST arbitrary orchestration names; intersect with host/contract-verified read-only names.
  // Offline in-memory sandbox mocks have zero network side effects and may preview spec queries.
  const trustedReadOnly = verifiedReadOnlyOrchestrations ?? VERIFIED_READ_ONLY_ORCHESTRATIONS
  const allowedReadOrchestrations = isOfflineMockEnterpriseOne(base)
    ? specQueryNames
    : new Set([...specQueryNames].filter((name) => trustedReadOnly.has(name)))
  return createReadOnlyHostMembrane(base, {
    reason: 'Docked preview blocks unverified or mutating live EnterpriseOne orchestrations.',
    allowedReadOrchestrations,
    blockedBehavior: 'simulated-error',
  }).enterpriseOne
}

interface SandboxPreviewResult {
  readonly entries: Record<string, unknown>
  readonly error: string | undefined
}

type SandboxCallStep = Extract<StackAction, { type: 'callOrchestration' }>

function resolveSandboxInputs(
  inputs: SandboxCallStep['inputs'],
  evalCtx: EvalContext,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {}
  for (const [key, expr] of Object.entries(inputs)) {
    resolved[key] = evaluateExpr(expr, evalCtx)
  }
  return resolved
}

function resolveSandboxRepeatingRows(
  step: SandboxCallStep,
  evalCtx: EvalContext,
): readonly Readonly<Record<string, unknown>>[] | undefined {
  const rowsPath = step.repeatingRowsPath?.trim()
  if (!rowsPath) {
    return undefined
  }
  const raw = readPath(evalCtx.state, rowsPath)
  const rows = Array.isArray(raw) ? raw.filter(isPlainRecord) : []
  const mappings = step.repeatingInputs
  if (mappings === undefined || Object.keys(mappings).length === 0) {
    return rows
  }
  return rows.map((row) => resolveSandboxInputs(mappings, { ...evalCtx, item: row }))
}

function sandboxQueryErrorMessage(
  bindingLabel: string,
  result: InvokeQueryResult,
): string | undefined {
  if (result.kind === 'thrown') {
    return `${bindingLabel}: ${result.thrown.message}`
  }
  if (isPlainRecord(result.reply) && result.reply['simulated'] === true) {
    const rawMsg = result.reply['message']
    return typeof rawMsg === 'string' && rawMsg.trim() !== ''
      ? rawMsg
      : `Blocked (simulated): sandbox preview blocked live call to ${bindingLabel} (read-only safety guard).`
  }
  if (result.outcome.status !== 'success') {
    return `${bindingLabel}: ${result.outcome.message}`
  }
  return undefined
}

function extractSandboxQueryValue(
  result: Extract<InvokeQueryResult, { kind: 'replied' }>,
): unknown {
  if (Array.isArray(result.extracted)) {
    return result.extracted
  }
  return detectReplyShape(result.reply).sampleRows
}

async function executeSandboxQueryStep(
  spec: StackSpec,
  step: SandboxCallStep,
  readOnlyHost: EnterpriseOne,
  entries: Record<string, unknown>,
): Promise<string | undefined> {
  const binding = spec.orchestrations[step.binding]
  if (!binding || binding.mode !== 'query') {
    return undefined
  }
  const evalCtx: EvalContext = {
    state: { ...spec.initialState, ...entries },
    user: readOnlyHost.user,
    ...(spec.derived ? { derivedDefs: spec.derived } : {}),
  }
  const resolvedInputs = resolveSandboxInputs(step.inputs, evalCtx)
  const repeatingRows =
    binding.inputFormat === 'repeating' ? resolveSandboxRepeatingRows(step, evalCtx) : undefined
  const result = await invokeQuery(
    readOnlyHost,
    binding,
    resolvedInputs,
    repeatingRows !== undefined ? { repeatingRows } : undefined,
  )
  const errorMessage = sandboxQueryErrorMessage(binding.label || binding.name, result)
  if (errorMessage !== undefined) {
    return errorMessage
  }
  if (result.kind === 'replied') {
    entries[step.targetStateKey ?? step.binding] = extractSandboxQueryValue(result)
  }
  return undefined
}

async function runCardReadOnlySandboxPreview(
  spec: StackSpec,
  card: StackCard,
  enterpriseOne: EnterpriseOne,
  verifiedReadOnlyOrchestrations?: ReadonlySet<string>,
): Promise<SandboxPreviewResult> {
  const readOnlyHost = createReadOnlyPreviewHost(
    enterpriseOne,
    spec,
    verifiedReadOnlyOrchestrations,
  )
  const entries: Record<string, unknown> = {}
  const errors: string[] = []
  const queryCalls = (card.onEnter ?? []).filter(
    (step): step is SandboxCallStep => step.type === 'callOrchestration',
  )
  for (const step of queryCalls) {
    const stepError = await executeSandboxQueryStep(spec, step, readOnlyHost, entries)
    if (stepError !== undefined) {
      errors.push(stepError)
    }
  }
  return {
    entries,
    error: errors.length > 0 ? errors.join(' ') : undefined,
  }
}

function renderTogglePillButton(options: {
  readonly active: boolean
  readonly icon: IconName
  readonly label: string
  readonly ariaLabel: string
  readonly iconOnly?: boolean
  readonly onPress: () => void
}): RemixNode {
  return (
    <button
      type="button"
      title={options.iconOnly ? options.label : undefined}
      aria-pressed={options.active}
      aria-label={options.ariaLabel}
      mix={[options.active ? togglePillActive : togglePill, on('click', options.onPress)]}
    >
      <Icon name={options.icon} size={12} />
      {options.iconOnly ? null : <span>{options.label}</span>}
    </button>
  )
}

export function VisualStudio(handle: Handle<VisualStudioProps>) {
  const st = createInitialStudioState(handle.props)
  st.ownerSignal = handle.signal
  const getMetadataFacade = createMetadataFacadeHolder()
  let lastInitialSel: StackSelection | undefined
  let appliedInitialCard = false
  let appliedInitialPanel = false
  const onRender = () => requestRender(handle)
  const onChange = (next: StackSpec) => handle.props.onChange(next)
  const stepHistory = (dir: 'undo' | 'redo') => stepStudioHistory(st, dir, onChange, onRender)
  const onJumpHistory = (target: { readonly kind: 'past' | 'future'; readonly index: number }) =>
    jumpStudioHistory(st, target, onChange, onRender)
  const commitSpec = (nextSpec: StackSpec, nextSelection?: StackSelection) =>
    commitStudioSpec(st, nextSpec, onChange, onRender, nextSelection)
  const applyPatch = (patch: StackPatch, nextSelection?: StackSelection) =>
    applyStudioPatch(
      st,
      st.history.present ?? handle.props.spec,
      patch,
      onChange,
      onRender,
      nextSelection,
    )
  const duplicateSelection = (target: StackSelection) =>
    runDuplicateAction(st, st.history.present ?? handle.props.spec, target, applyPatch)

  handle.queueTask(() => {
    bindStudioShortcuts({
      signal: handle.signal,
      st,
      getSpec: () => st.history.present ?? handle.props.spec,
      stepHistory,
      duplicateSelection,
      applyPatch,
      onMoveKeyDown: createStudioMoveKeyHandler({
        st,
        getSpec: () => st.history.present ?? handle.props.spec,
        onChange,
        applyPatch,
        duplicateSelection,
        onRender,
      }),
      onRender,
    })
    bindResponsiveOutline(handle.signal, st, onRender)
  })

  return () => {
    const props = handle.props
    const { spec, enterpriseOne, offline, initialSelection, initialCardId, initialPanel } = props
    const activeMetadataFacade = getMetadataFacade(enterpriseOne, offline)
    syncStudioState(st, spec)
    if (!appliedInitialCard && initialCardId && spec.cards.some((c) => c.id === initialCardId)) {
      appliedInitialCard = true
      st.activeCardId = initialCardId
      st.selection = { kind: 'card', cardId: initialCardId }
    }
    if (!appliedInitialPanel && initialPanel !== undefined) {
      appliedInitialPanel = true
      applyInitialStudioPanel(st, initialPanel)
    }
    if (initialSelection !== undefined && initialSelection !== lastInitialSel) {
      lastInitialSel = initialSelection
      if ('cardId' in initialSelection) {
        st.activeCardId = initialSelection.cardId
      }
      st.selection = initialSelection
    }
    const viewSpec = resolveStudioViewSpec(st, spec)
    const activeCard = viewSpec.cards.find((c) => c.id === st.activeCardId) ?? viewSpec.cards[0]
    syncScriptLint(st, viewSpec, (fn) => handle.queueTask(fn), onRender)
    const findings = [...lintStackSpec(viewSpec), ...st.scriptFindings]
    const setSelection = (next: StackSelection) => {
      if ('cardId' in next) {
        st.activeCardId = next.cardId
      }
      st.inspectorOpen ||= next.kind === 'stack' || (!st.focusMode && next.kind !== 'card')
      st.selection = next
      onRender()
    }
    const openOverlay = (overlay: StudioActiveOverlay) => openStudioOverlay(st, overlay, onRender)

    return (
      <section
        aria-label="Visual Studio"
        mix={[
          studioShell,
          on('pointerdown', () => dismissStudioMoveMenu(st, onRender)),
          on('click', () => dismissStudioPopovers(st, onRender)),
          on('contextmenu', (event) => handleStudioContextMenu({ event, st, spec, onRender })),
        ]}
      >
        {renderStudioTopBar({
          st,
          spec,
          viewSpec,
          activeCard,
          findings,
          setSelection,
          commitSpec,
          applyPatch,
          stepHistory,
          onJumpHistory,
          onOpenSnapshots: () => openOverlay({ kind: 'snapshots' }),
          onAddJdeData: () => openOverlay(openAddOrchOverlay('dataService')),
          session: { user: enterpriseOne.user, aisConnected: isAisSessionLive(handle.props) },
          onRender,
        })}
        {renderStudioOverlays({
          st,
          spec,
          enterpriseOne,
          metadataFacade: activeMetadataFacade,
          lastFailedTrace: handle.props.lastFailedTrace,
          allowedProviders: handle.props.allowedProviders,
          discoveredOrchestrations: handle.props.discoveredOrchestrations,
          onOpenInOrchestrator: handle.props.onOpenInOrchestrator,
          onSelect: setSelection,
          onPatch: applyPatch,
          onCommitSpec: commitSpec,
          onRender,
        })}
        {renderConnectedWorkspace({
          st,
          spec,
          viewSpec,
          activeCard,
          enterpriseOne,
          verifiedReadOnlyOrchestrations: props.verifiedReadOnlyOrchestrations,
          metadataFacade: activeMetadataFacade,
          onOpenInOrchestrator: props.onOpenInOrchestrator,
          stackActions: props.stackActions,
          setSelection,
          commitSpec,
          applyPatch,
          duplicateSelection,
          openOverlay,
          onOpenMoveMenu: (target, anchor) =>
            openStudioMoveMenuAtAnchor(st, st.history.present ?? spec, target, anchor, onRender),
          onRender,
          createReadOnlyPreviewHost,
          renderTogglePillButton,
          runCardReadOnlySandboxPreview,
        })}
        {renderStudioMoveOverlay({ st, spec, onChange, applyPatch, duplicateSelection, onRender })}
        {renderUndoToast(st, stepHistory, onRender)}
      </section>
    )
  }
}
