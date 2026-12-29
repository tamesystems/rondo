import { noticeStrip } from './visual-studio-styles.ts'
import { type RemixNode } from 'remix/component'
import {
  fetchJargonLabels,
  type AiCopilotProvider,
  type DiscoveredOrchestration,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import {
  applyGeneratedCardToSpec,
  buildStackCatalogPrompt,
  findBlockInTree,
  generateCardFromOrchestration,
  lintStackSpec,
  type StackBlock,
  type StackCard,
  type StackPatch,
  type StackSelection,
  type StackSpec,
  type StudioJdeMetadataFacade,
} from '@tamesystems/rondo-stacks'
import { Banner } from '@tamesystems/rondo-ui'
import {
  AddOrchestrationModal,
  applyDetectedOrchestrationToSpec,
} from './AddOrchestrationModal.tsx'
import { AiCopilotDrawer, renderAiPromptModal } from './AiCopilotDrawer.tsx'
import { CommandPaletteModal, type PaletteCommand } from './CommandPaletteModal.tsx'
import {
  captureDocumentRevision,
  isSameDocumentRevision,
  type ScopedAsyncToken,
} from './document-revision.ts'
import { DriftCheckModal } from './DriftCheckModal.tsx'
import { canRedo, canUndo } from './history.ts'
import { PatchPreviewModal } from './PatchPreviewModal.tsx'
import { SnapshotsModal } from './SnapshotsModal.tsx'
import {
  allocateUniqueId,
  allocateUniqueStateKey,
  applyAutoFixAllFindings,
  buildDeleteSelectionPatch,
  buildPasteBlockPatch,
  buildQuickFixForFinding,
  collectBlockIds,
  createStarterBlock,
} from './studio-helpers.ts'
import {
  openAddBlockOverlay,
  openAddOrchOverlay,
  openPatchPreviewOverlay,
  toggleSimpleStudioOverlay,
} from './studio-overlay.ts'
import { StudioTopBar } from './StudioTopBar.tsx'
import type { SimulatorCallTrace } from '../RunSimulatorBar.tsx'
import { PublishPlayerModal } from '../PublishPlayerModal.tsx'
import { readBootTrustManifest } from '../signing-pins.ts'
import {
  addStudioCard,
  closeOverlayIfKind,
  closeStudioOverlay,
  handleStudioEscape,
  hasOpenStudioOverlay,
  jumpToPreflightFinding,
  studioScope,
  toggleStudioInspector,
  toggleStudioOutline,
  type StudioState,
} from './visual-studio-state.ts'
import { attachShortcuts, renderBlockPicker } from './visual-studio-canvas.tsx'
import { startCardDragSession } from './visual-studio-drag-menus.tsx'

const PALETTE_STATE_MUTATORS: Record<
  Exclude<NonNullable<PaletteCommand['actionId']>, 'addCard' | 'addBlock'>,
  (st: StudioState) => void
> = {
  flowMap: (st) => {
    st.flowMapOpen = !st.flowMapOpen
  },
  outline: (st) => toggleStudioOutline(st),
  preflight: (st) => {
    st.activeOverlay = { kind: 'preflight' }
  },
  snapshots: (st) => {
    st.activeOverlay = { kind: 'snapshots' }
  },
  publish: (st) => {
    st.activeOverlay = { kind: 'publish' }
  },
  addDataService: (st) => {
    st.activeOverlay = openAddOrchOverlay('dataService')
  },
  addOrchestration: (st) => {
    st.activeOverlay = openAddOrchOverlay('orchestration')
  },
  driftCheck: (st) => {
    st.activeOverlay = { kind: 'drift' }
  },
  viewportCafeOne: (st) => {
    st.flowMapOpen = false
    st.canvasViewport = 'cafeone'
  },
  viewportPrint: (st) => {
    st.flowMapOpen = false
    st.canvasViewport = 'print'
  },
  impact: (st) => {
    st.flowMapOpen = true
  },
}

function runPaletteAction(options: {
  readonly actionId: NonNullable<PaletteCommand['actionId']>
  readonly st: StudioState
  readonly spec: StackSpec
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => void
  readonly onRender: () => void
}): void {
  const { actionId, st, spec, applyPatch, onRender } = options
  if (actionId === 'addBlock') {
    const cardId = st.activeCardId || spec.initialCard
    st.activeOverlay = openAddBlockOverlay({ cardId })
    onRender()
    return
  }
  if (actionId === 'addCard') {
    addStudioCard(st, spec, applyPatch)
    return
  }
  PALETTE_STATE_MUTATORS[actionId](st)
  onRender()
}

export function renderAiStudioOverlays(
  st: StudioState,
  spec: StackSpec,
  lastFailedTrace: SimulatorCallTrace | undefined,
  onCommitSpec: (next: StackSpec) => void,
  onRender: () => void,
  allowedProviders?: readonly AiCopilotProvider[],
  discoveredOrchestrations?: readonly DiscoveredOrchestration[],
): RemixNode {
  const overlay = st.activeOverlay
  if (overlay.kind === 'aiPrompt') {
    return renderAiPromptModal(
      spec,
      overlay.copied,
      () => {
        void navigator.clipboard
          ?.writeText(buildStackCatalogPrompt({ currentSpec: spec }))
          .catch(() => undefined)
        st.activeOverlay = { kind: 'aiPrompt', copied: true }
        onRender()
      },
      () => {
        closeStudioOverlay(st)
        onRender()
      },
    )
  }
  if (overlay.kind === 'patchPreview') {
    return (
      <PatchPreviewModal
        currentSpec={spec}
        initialJson={overlay.initialJson}
        onApply={(nextSpec) => {
          closeStudioOverlay(st)
          onCommitSpec(nextSpec)
        }}
        onClose={() => {
          closeStudioOverlay(st)
          onRender()
        }}
      />
    )
  }
  if (overlay.kind === 'copilot') {
    return (
      <AiCopilotDrawer
        spec={spec}
        selection={st.selection}
        lastFailedTrace={lastFailedTrace}
        allowedProviders={allowedProviders}
        discoveredOrchestrations={discoveredOrchestrations}
        ghostPreviewActive={
          st.copilotGhostPreview !== undefined &&
          isSameDocumentRevision(
            st.copilotGhostPreview.token,
            st.trackedSpecId,
            st.documentRevision,
          )
        }
        onPreviewGhostDiff={(nextSpec, diff) => {
          st.copilotGhostPreview = {
            spec: nextSpec,
            diff,
            token: captureDocumentRevision(st.trackedSpecId, st.documentRevision),
          }
          onRender()
        }}
        onClearGhostDiff={() => {
          if (st.copilotGhostPreview !== undefined) {
            st.copilotGhostPreview = undefined
            onRender()
          }
        }}
        onApplySpec={(nextSpec) => {
          st.copilotGhostPreview = undefined
          onCommitSpec(nextSpec)
        }}
        onInspectInPatchModal={(rawJson) => {
          st.copilotGhostPreview = undefined
          st.activeOverlay = openPatchPreviewOverlay(rawJson)
          onRender()
        }}
        onClose={() => {
          closeStudioOverlay(st)
          onRender()
        }}
      />
    )
  }
  return null
}

function renderBlockPickerOverlay(options: {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly onPatch: (patch: StackPatch, nextSelection?: StackSelection) => void
  readonly onRender: () => void
}): RemixNode {
  const { st, spec, onPatch, onRender } = options
  if (st.activeOverlay.kind !== 'addBlock') {
    return null
  }
  const target = st.activeOverlay.target
  return renderBlockPicker(
    target,
    spec,
    (kind, references) => {
      const targetCard = spec.cards.find((c) => c.id === target.cardId) ?? spec.cards[0]
      if (!targetCard) {
        closeStudioOverlay(st)
        onRender()
        return
      }
      const block = createStarterBlock(kind, collectBlockIds(targetCard.blocks), references)
      closeStudioOverlay(st)
      st.flowMapOpen = false
      onPatch(
        {
          op: 'addBlock',
          cardId: targetCard.id,
          parentBlockId: target.parentBlockId,
          pane: target.pane,
          index: target.index,
          block,
        },
        { kind: 'block', cardId: targetCard.id, blockId: block.id },
      )
    },
    () => {
      closeStudioOverlay(st)
      onRender()
    },
  )
}

function beginGenerateCard(st: StudioState, onRender: () => void): ScopedAsyncToken {
  const token = st.generateCardGuard.begin(studioScope(st, 'generateCard'))
  closeStudioOverlay(st)
  onRender()
  return token
}

function isGenerateCardCurrent(st: StudioState, token: ScopedAsyncToken, onRender: () => void) {
  if (st.ownerSignal?.aborted) {
    return false
  }
  const ok = st.generateCardGuard.isCurrent(token, studioScope(st, 'generateCard'))
  if (!ok) {
    st.undoToast = { kind: 'notice', message: 'Skipped generated card; stack changed.' }
    onRender()
  }
  return ok
}

function commitGeneratedOrchestrationCard(options: {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly orch: Parameters<typeof generateCardFromOrchestration>[0]['orchestration']
  readonly mode: Parameters<typeof generateCardFromOrchestration>[0]['mode']
  readonly target: Parameters<typeof generateCardFromOrchestration>[0]['target']
  readonly onCommitSpec: (nextSpec: StackSpec, nextSelection?: StackSelection) => void
  readonly onRender: () => void
}): void {
  const { st, spec, orch, mode, target } = options
  const token = beginGenerateCard(st, options.onRender)
  const client = options.enterpriseOne.client
  const loadJargon =
    client.callAISService !== undefined && orch.inputs.length > 0
      ? fetchJargonLabels(
          client,
          orch.inputs.map((inp) => inp.name),
        ).catch(() => undefined)
      : Promise.resolve(undefined)
  void loadJargon.then((jargonLabels) => {
    if (!isGenerateCardCurrent(st, token, options.onRender)) {
      return
    }
    const cardId = allocateUniqueId('', orch.name, new Set(spec.cards.map((c) => c.id)))
    const bindingKey = allocateUniqueStateKey(orch.name, new Set(Object.keys(spec.orchestrations)))
    const generated = generateCardFromOrchestration({
      orchestration: orch,
      mode,
      target,
      jargonLabels,
      cardId,
      bindingKey,
    })
    const nextSpec = applyGeneratedCardToSpec(spec, generated)
    options.onCommitSpec(nextSpec, { kind: 'card', cardId: generated.card.id })
  })
}

export function renderStudioOverlays(options: {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly metadataFacade: StudioJdeMetadataFacade
  readonly lastFailedTrace?: SimulatorCallTrace | undefined
  readonly allowedProviders?: readonly AiCopilotProvider[] | undefined
  readonly discoveredOrchestrations?: readonly DiscoveredOrchestration[] | undefined
  readonly onOpenInOrchestrator?: ((orchName: string) => void) | undefined
  readonly onSelect: (next: StackSelection) => void
  readonly onPatch: (patch: StackPatch, nextSelection?: StackSelection) => void
  readonly onCommitSpec: (nextSpec: StackSpec, nextSelection?: StackSelection) => void
  readonly onRender: () => void
}): RemixNode {
  const { st, spec, onOpenInOrchestrator } = options
  const overlay = st.activeOverlay
  const firstOrchestration = Object.values(spec.orchestrations)[0]?.name
  return (
    <>
      {renderBlockPickerOverlay(options)}
      {st.patchError ? (
        <div mix={noticeStrip}>
          <Banner tone="danger" headline="Could not apply edit" guidance={st.patchError} />
        </div>
      ) : null}
      {overlay.kind === 'addOrch' ? (
        <AddOrchestrationModal
          client={options.enterpriseOne.client}
          metadataFacade={options.metadataFacade}
          existingKeys={Object.keys(spec.orchestrations)}
          initialSourceKind={overlay.sourceKind}
          onAdd={(key, binding, detected) => {
            closeStudioOverlay(st)
            if (detected !== undefined) {
              const targetCardId = 'cardId' in st.selection ? st.selection.cardId : spec.initialCard
              const wired = applyDetectedOrchestrationToSpec(
                spec,
                targetCardId,
                key,
                binding,
                detected,
              )
              options.onCommitSpec(wired.spec)
              options.onSelect(
                wired.blockId !== ''
                  ? { kind: 'block', cardId: targetCardId, blockId: wired.blockId }
                  : { kind: 'orchestration', key },
              )
              return
            }
            options.onPatch(
              { op: 'setOrchestration', key, binding },
              { kind: 'orchestration', key },
            )
          }}
          onGenerateCard={(orch, mode, target) =>
            commitGeneratedOrchestrationCard({
              st,
              spec,
              enterpriseOne: options.enterpriseOne,
              orch,
              mode,
              target,
              onCommitSpec: options.onCommitSpec,
              onRender: options.onRender,
            })
          }
          onClose={() => {
            closeStudioOverlay(st)
            options.onRender()
          }}
        />
      ) : null}
      {renderAiStudioOverlays(
        st,
        spec,
        options.lastFailedTrace,
        options.onCommitSpec,
        options.onRender,
        options.allowedProviders,
        options.discoveredOrchestrations,
      )}
      {overlay.kind === 'snapshots' ? (
        <SnapshotsModal
          spec={spec}
          onRestore={(restored) => {
            closeStudioOverlay(st)
            options.onCommitSpec(restored)
          }}
          onClose={() => {
            closeStudioOverlay(st)
            options.onRender()
          }}
        />
      ) : null}
      {overlay.kind === 'publish' ? (
        <PublishPlayerModal
          spec={spec}
          enterpriseOne={options.enterpriseOne}
          trustManifest={readBootTrustManifest()}
          onClose={() => {
            closeStudioOverlay(st)
            options.onRender()
          }}
        />
      ) : null}
      {overlay.kind === 'drift' ? (
        <DriftCheckModal
          spec={spec}
          enterpriseOne={options.enterpriseOne}
          onApplyPatch={(patch) => options.onPatch(patch)}
          onClose={() => {
            closeStudioOverlay(st)
            options.onRender()
          }}
        />
      ) : null}
      {overlay.kind === 'commandPalette' ? (
        <CommandPaletteModal
          spec={spec}
          onSelectTarget={(next) => {
            st.flowMapOpen = false
            options.onSelect(next)
          }}
          onRunAction={(actionId) =>
            runPaletteAction({
              actionId,
              st,
              spec,
              applyPatch: options.onPatch,
              onRender: options.onRender,
            })
          }
          onOpenImpact={
            onOpenInOrchestrator && firstOrchestration !== undefined
              ? () => onOpenInOrchestrator(firstOrchestration)
              : undefined
          }
          onClose={() => {
            if (st.activeOverlay.kind === 'commandPalette') {
              closeStudioOverlay(st)
            }
            options.onRender()
          }}
        />
      ) : null}
    </>
  )
}

export function renderStudioTopBar(options: {
  readonly st: StudioState
  readonly spec: StackSpec
  readonly viewSpec: StackSpec
  readonly activeCard: StackCard | undefined
  readonly findings: ReturnType<typeof lintStackSpec>
  readonly setSelection: (next: StackSelection) => void
  readonly commitSpec: (next: StackSpec) => void
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => void
  readonly stepHistory: (dir: 'undo' | 'redo') => void
  readonly onJumpHistory: (target: {
    readonly kind: 'past' | 'future'
    readonly index: number
  }) => void
  readonly onOpenSnapshots: () => void
  readonly onAddJdeData: () => void
  readonly session: { readonly user: EnterpriseOne['user']; readonly aisConnected: boolean }
  readonly onRender: () => void
}): RemixNode {
  const {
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
    onOpenSnapshots,
    onAddJdeData,
    onRender,
  } = options
  const editCount = st.history.past.length
  const draftStatusLabel =
    editCount === 0
      ? 'Draft · saved in this browser'
      : `Draft · ${editCount} ${editCount === 1 ? 'edit' : 'edits'}`
  const draftStatusTooltip =
    editCount === 0
      ? 'Drafts are saved automatically in this browser only. Export a Classic Page ZIP or publish to share in EnterpriseOne.'
      : `${editCount} ${editCount === 1 ? 'change' : 'changes'} saved in this browser only (not yet exported or published to EnterpriseOne).`
  return (
    <StudioTopBar
      spec={viewSpec}
      cards={viewSpec.cards}
      activeCardId={activeCard?.id ?? ''}
      activeDragId={st.activeDragId}
      outlineOpen={st.outlineOpen}
      inspectorOpen={st.inspectorOpen}
      flowMapOpen={st.flowMapOpen}
      draftStatusLabel={draftStatusLabel}
      draftStatusTooltip={draftStatusTooltip}
      connection={options.session.user}
      aisConnected={options.session.aisConnected}
      focusMode={st.focusMode}
      canUndo={canUndo(st.history)}
      canRedo={canRedo(st.history)}
      historyPastLabels={st.history.pastLabels}
      historyPastTimestamps={st.history.pastTimestamps}
      historyPresentLabel={st.history.presentLabel}
      historyPresentTimestamp={st.history.presentTimestamp}
      historyFutureLabels={st.history.futureLabels}
      historyOpen={st.activeOverlay.kind === 'history'}
      findings={findings}
      preflightOpen={st.activeOverlay.kind === 'preflight'}
      onOpenSnapshots={onOpenSnapshots}
      onToggleOutline={() => toggleStudioOutline(st, onRender)}
      onToggleInspector={() => toggleStudioInspector(st, onRender)}
      onToggleFlowMap={() => {
        st.flowMapOpen = !st.flowMapOpen
        closeOverlayIfKind(st, 'addBlock')
        onRender()
      }}
      onOpenCommandPalette={() => {
        st.activeOverlay = { kind: 'commandPalette' }
        onRender()
      }}
      onSelectCard={(cardId) => {
        st.activeCardId = cardId
        closeOverlayIfKind(st, 'addBlock')
        st.flowMapOpen = false
        setSelection({ kind: 'card', cardId })
      }}
      onDragCardPointerDown={(cardId, event, sourceEl, hostEl) =>
        startCardDragSession({
          st,
          baseSpec: st.history.present ?? spec,
          cardId,
          event,
          sourceEl,
          hostEl,
          onCommit: (next) => commitSpec(next),
          onRender,
        })
      }
      onAddCard={() => addStudioCard(st, spec, applyPatch)}
      onAddJdeData={onAddJdeData}
      onUndo={() => stepHistory('undo')}
      onRedo={() => stepHistory('redo')}
      onToggleHistory={() => {
        st.activeOverlay = toggleSimpleStudioOverlay(st.activeOverlay, 'history')
        onRender()
      }}
      onCloseHistory={() => closeOverlayIfKind(st, 'history', onRender)}
      onJumpHistory={onJumpHistory}
      onTogglePreflight={() => {
        st.activeOverlay = toggleSimpleStudioOverlay(st.activeOverlay, 'preflight')
        onRender()
      }}
      onJumpFinding={(finding) => jumpToPreflightFinding(st, viewSpec, finding, setSelection)}
      onQuickFixFinding={(finding) => {
        const fix = buildQuickFixForFinding(viewSpec, finding)
        if (fix) {
          applyPatch(fix.patch, fix.nextSelection)
        }
      }}
      onAutoFixAll={() => {
        const result = applyAutoFixAllFindings(viewSpec, findings)
        if (result.fixedCount > 0) {
          commitSpec(result.spec)
        }
      }}
      onClosePreflight={() => closeOverlayIfKind(st, 'preflight', onRender)}
    />
  )
}

let copiedBlockClipboard: StackBlock | undefined

export function bindStudioShortcuts(options: {
  readonly signal: AbortSignal
  readonly st: StudioState
  readonly getSpec: () => StackSpec
  readonly stepHistory: (dir: 'undo' | 'redo') => void
  readonly duplicateSelection: (target: StackSelection) => void
  readonly applyPatch: (patch: StackPatch, nextSelection?: StackSelection) => void
  readonly onMoveKeyDown: (event: KeyboardEvent) => boolean
  readonly onRender: () => void
}): void {
  const { signal, st, getSpec, stepHistory, duplicateSelection, applyPatch, onRender } = options
  attachShortcuts(signal, {
    onMoveKeyDown: options.onMoveKeyDown,
    onEscape: () => {
      handleStudioEscape(st)
      onRender()
    },
    onCommandPalette: () => {
      st.activeOverlay = toggleSimpleStudioOverlay(st.activeOverlay, 'commandPalette')
      onRender()
    },
    onToggleInspector: () => toggleStudioInspector(st, onRender),
    onOpenCopilot: () => {
      st.activeOverlay = { kind: 'copilot' }
      onRender()
    },
    onCopyBlock: () => {
      const sel = st.selection
      if (sel.kind !== 'block') {
        return
      }
      const card = getSpec().cards.find((c) => c.id === sel.cardId)
      const found = card ? findBlockInTree(card.blocks, sel.blockId) : undefined
      if (found) {
        copiedBlockClipboard = structuredClone(found)
        st.undoToast = { kind: 'notice', message: `Copied ${found.kind} block` }
        onRender()
      }
    },
    onPasteBlock: () => {
      if (!copiedBlockClipboard || hasOpenStudioOverlay(st)) {
        return
      }
      const plan = buildPasteBlockPatch(getSpec(), st.activeCardId, copiedBlockClipboard)
      if (plan) {
        applyPatch(plan.patch, plan.nextSelection)
      }
    },
    onUndo: () => stepHistory('undo'),
    onRedo: () => stepHistory('redo'),
    onDuplicate: () => {
      if (!hasOpenStudioOverlay(st)) {
        duplicateSelection(st.selection)
      }
    },
    onDelete: () => {
      const plan = hasOpenStudioOverlay(st) ? undefined : buildDeleteSelectionPatch(st.selection)
      if (plan) {
        applyPatch(plan.patch, plan.nextSelection)
      }
    },
  })
}
