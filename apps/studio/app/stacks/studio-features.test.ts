import { describe, expect, it } from 'vite-plus/test'

import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  analyzeStackDataFlow,
  applyColumnMapping,
  applyStackPatch,
  buildCncRunbookMarkdown,
  buildDataServicePayload,
  buildMasterDetailStackFromReply,
  buildOmwTransferManifest,
  buildSpreadsheetUploadStack,
  buildSupportBundle,
  buildTableXlsxBytes,
  checkStackBindingDrift,
  collectSpecReferencedRoles,
  collectTableValidationErrors,
  computeChartSeries,
  computeDonutArcs,
  computeMetricValue,
  DEFAULT_USER_ROLES_ORCHESTRATION,
  detectReplyShape,
  diffStackSpecs,
  evaluateExpr,
  evaluatePredicate,
  explainJdeCallFailure,
  extractRolesFromF95921Reply,
  filterRowsByQbe,
  formatCellValue,
  formatJdeJulianDate,
  formatRelativeDate,
  groupTableRows,
  HELD_ORDERS_STACK,
  inferColumnFormat,
  lintStackSpec,
  loadJdeUserRoles,
  matchesQbeFilter,
  parseClipboardGrid,
  parseStackSpec,
  runStackSmokeChecklist,
  StackSession,
  suggestColumnMapping,
  toDetectedTableColumns,
  validateEditableCell,
} from '@tamesystems/rondo-stacks'

import {
  applyDetectedOrchestrationToSpec,
  parseSampleAisJson,
} from './studio/AddOrchestrationModal.tsx'

import {
  defaultSimulatorConfig,
  wrapSimulatedEnterpriseOne,
  type SimulatorCallTrace,
} from './RunSimulatorBar.tsx'
import { collectCommandPaletteItems, filterPaletteItems } from './studio/CommandPaletteModal.tsx'
import { extractCardFlowGraph } from './studio/FlowMapView.tsx'
import {
  createHistory,
  jumpToFutureHistory,
  jumpToPastHistory,
  pushHistory,
  redoHistory,
  undoHistory,
} from './studio/history.ts'
import { analyzeImportedStackFile } from './studio/ImportStackModal.tsx'
import { collectBindableValues, findUnknownTemplateTokens } from './studio/InspectorControls.tsx'
import { JDE_FIELD_PRESETS } from './studio/InspectorParts.tsx'
import {
  buildJdeLookupPresetPatches,
  createCustomUdcPreset,
  JDE_VISUAL_ASSIST_PRESETS,
} from './studio/jde-presets.ts'
import { previewAiJsonInput } from './studio/PatchPreviewModal.tsx'
import { deleteSnapshot, listSnapshots, saveSnapshot } from './studio/snapshots.ts'
import {
  applyAutoFixAllFindings,
  buildDuplicateSelectionPatch,
  buildQuickFixForFinding,
  buildTransferBlockToCardPatches,
  findResourceUsages,
  humanizeFindingLocation,
  selectionForFinding,
} from './studio/studio-helpers.ts'
import { STACK_TEMPLATES } from './templates.ts'
import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key)
    },
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
  }
}

describe('RunSimulatorBar wrapSimulatedEnterpriseOne', () => {
  const { client } = createFakeOrchestrationClient(() => ({
    jde__status: 'SUCCESS',
    rows: [{ id: 1 }],
  }))
  const base: EnterpriseOne = {
    user: { userId: 'BASE_USER', environment: 'JDV920' },
    client,
  }

  it('returns the original connection untouched when simulator is at defaults', () => {
    const wrapped = wrapSimulatedEnterpriseOne(base, defaultSimulatorConfig(base))
    expect(wrapped).toBe(base)
  })

  it('spoofs user/env and injects error, unknown timeout, and empty replies', async () => {
    const errE1 = wrapSimulatedEnterpriseOne(base, {
      network: 'error',
      environment: 'JPD920',
      userId: 'PROD_OP',
    })
    expect(errE1.user.environment).toBe('JPD920')
    expect(errE1.user.userId).toBe('PROD_OP')
    const errReply = (await errE1.client.invoke('ORCH_X', {})) as Record<string, unknown>
    expect(errReply.status).toBe('ERROR')

    const unknownE1 = wrapSimulatedEnterpriseOne(base, {
      network: 'unknown',
      environment: 'JDV920',
      userId: 'BASE_USER',
    })
    await expect(unknownE1.client.invoke('ORCH_X', {})).rejects.toBeInstanceOf(OutcomeUnknownError)

    const emptyE1 = wrapSimulatedEnterpriseOne(base, {
      network: 'empty',
      environment: 'JDV920',
      userId: 'BASE_USER',
    })
    const emptyReply = (await emptyE1.client.invoke('ORCH_X', {})) as Record<string, unknown>
    expect(emptyReply.rows).toEqual([])

    const dryRunE1 = wrapSimulatedEnterpriseOne(
      base,
      { network: 'dryRun', environment: 'JPD920', userId: 'PROD_OP' },
      new Set(['ORCH_MUTATE']),
      undefined,
      undefined,
      new Set(['ORCH_READ']),
    )
    // Unmodeled invoke under identity override is blocked fail-closed by the ReadOnlyHost membrane;
    // explicit mode: 'read' succeeds while mutations stay dry-run.
    await expect(dryRunE1.client.invoke('ORCH_READ', {})).rejects.toThrow(/RehearsalRealm/)
    const liveRead = (await dryRunE1.client.invoke('ORCH_READ', {}, { mode: 'read' })) as Record<
      string,
      unknown
    >
    expect(liveRead.rows).toEqual([{ id: 1 }])
    const blockedWrite = (await dryRunE1.client.invoke('ORCH_MUTATE', {
      order: '100',
    })) as Record<string, unknown>
    expect(blockedWrite.dryRun).toBe(true)
    expect(blockedWrite.jde__status).toBe('SUCCESS')
  })
})

describe('PatchPreviewModal previewAiJsonInput', () => {
  it('previews a StackPatch array and catches invalid JSON or bad patches', () => {
    const ok = previewAiJsonInput(
      HELD_ORDERS_STACK,
      JSON.stringify([{ op: 'setMeta', title: 'Renamed Orders', printable: true }]),
    )
    expect(ok.ok).toBe(true)
    expect(ok.nextSpec?.meta.title).toBe('Renamed Orders')
    expect(ok.nextSpec?.meta.printable).toBe(true)
    expect(ok.afterErrors).toBe(0)

    const badJson = previewAiJsonInput(HELD_ORDERS_STACK, '{not valid')
    expect(badJson.ok).toBe(false)
    expect(badJson.error).toContain('Invalid JSON')

    const fullOk = previewAiJsonInput(HELD_ORDERS_STACK, JSON.stringify(HELD_ORDERS_STACK))
    expect(fullOk.ok).toBe(true)
    expect(fullOk.changeLines[0]).toContain(HELD_ORDERS_STACK.meta.title)
  })
})

describe('Named version snapshots', () => {
  it('saves, lists, and deletes named snapshots safely', () => {
    const storage = createMemoryStorage()
    const saved = saveSnapshot(
      HELD_ORDERS_STACK,
      'Before bulk release',
      new Date('2026-12-10T12:00:00Z'),
      storage,
    )
    expect(saved).toHaveLength(1)
    expect(saved[0]?.name).toBe('Before bulk release')

    const loaded = listSnapshots(HELD_ORDERS_STACK.meta.id, storage)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]?.spec.meta.id).toBe(HELD_ORDERS_STACK.meta.id)

    const afterDelete = deleteSnapshot(HELD_ORDERS_STACK.meta.id, saved[0]!.id, storage)
    expect(afterDelete).toHaveLength(0)
  })
})

describe('Built-in Studio templates', () => {
  it('parses and passes safety preflight with zero findings for every template', () => {
    expect(STACK_TEMPLATES.map((t) => t.id)).toContain('multi-line-entry')
    expect(STACK_TEMPLATES.map((t) => t.id)).toContain('triage-dashboard')
    for (const template of STACK_TEMPLATES) {
      const spec = template.build(new Set())
      const parsed = parseStackSpec(spec)
      expect(parsed.ok, `Template "${template.id}" failed parse`).toBe(true)
      const findings = lintStackSpec(spec)
      expect(findings, `Template "${template.id}" had preflight findings`).toEqual([])
    }
  })
})

describe('Preflight breadcrumbs & split-pane finding navigation', () => {
  it('turns real lint dot-paths into plain BA breadcrumbs and jumps to exact blocks and buttons', () => {
    const triageTpl = STACK_TEMPLATES.find((t) => t.id === 'triage-dashboard')!
    const spec = triageTpl.build(new Set())
    const card = spec.cards[0]!
    const [firstOrchKey, firstOrch] = Object.entries(spec.orchestrations)[0]!
    expect(humanizeFindingLocation(spec, `orchestrations.${firstOrchKey}`)).toBe(
      `Orchestration · ${firstOrch.label}`,
    )
    expect(humanizeFindingLocation(spec, `cards.${card.id}.onEnter`)).toBe(
      `${card.title} · When card opens`,
    )
    expect(humanizeFindingLocation(spec, 'meta.docUrl')).toBe(
      'Stack settings · Help documentation URL',
    )
    const splitBlock = card.blocks.find((b) => b.kind === 'split')!
    if (splitBlock.kind !== 'split') {
      throw new Error('Expected split block')
    }
    const rightLoc = `cards.${card.id}.${splitBlock.id}.right.${splitBlock.right[0]!.id}`
    expect(humanizeFindingLocation(spec, rightLoc)).toContain(card.title)
    const target = selectionForFinding(spec, {
      severity: 'warning',
      code: 'UNKNOWN_ORCHESTRATION',
      message: 'Test',
      location: rightLoc,
    })
    expect(target.selection).toEqual({
      kind: 'block',
      cardId: card.id,
      blockId: splitBlock.right[0]!.id,
    })

    const multiTpl = STACK_TEMPLATES.find((t) => t.id === 'multi-line-entry')!
    const multiSpec = multiTpl.build(new Set())
    const btnLoc = 'cards.review.review-actions.btn-post-grid'
    expect(humanizeFindingLocation(multiSpec, btnLoc)).toBe(
      'Review & post · Action Bar · Post to EnterpriseOne',
    )
    expect(
      selectionForFinding(multiSpec, {
        severity: 'warning',
        code: 'INCOMPLETE_REPEATING_CALL',
        message: 'Test',
        location: btnLoc,
      }),
    ).toEqual({
      cardId: 'review',
      selection: {
        kind: 'action',
        cardId: 'review',
        blockId: 'review-actions',
        buttonId: 'btn-post-grid',
      },
    })
  })
})

describe('Flow Map extraction & Duplicate selection patches', () => {
  it('extracts card transitions, drawer targets, guards, and JDE actions for FlowMapView', () => {
    const nodes = extractCardFlowGraph(HELD_ORDERS_STACK)
    expect(nodes).toHaveLength(2)
    expect(nodes[0]?.isInitial).toBe(true)
    expect(nodes[0]?.edges.some((e) => e.kind === 'card' || e.kind === 'drawer')).toBe(true)
    expect(nodes[1]?.edges.some((e) => e.kind === 'mutation')).toBe(true)

    const drawerSpec = {
      ...HELD_ORDERS_STACK,
      cards: HELD_ORDERS_STACK.cards.map((card, i) =>
        i === 0
          ? {
              ...card,
              blocks: [
                ...card.blocks,
                {
                  kind: 'actions' as const,
                  id: 'drawer-actions',
                  buttons: [
                    {
                      id: 'btn-drawer',
                      label: 'Inspect drawer',
                      actions: [
                        {
                          type: 'navigate' as const,
                          cardId: HELD_ORDERS_STACK.cards[1]!.id,
                          presentation: 'drawer' as const,
                        },
                      ],
                    },
                  ],
                },
              ],
            }
          : card,
      ),
    }
    const drawerNodes = extractCardFlowGraph(drawerSpec)
    expect(drawerNodes[0]?.edges.some((e) => e.kind === 'drawer')).toBe(true)
    expect(drawerNodes[1]?.isDrawerTarget).toBe(true)
  })

  it('duplicates nested blocks, fields, buttons, and cards with fresh unique IDs', () => {
    const firstCard = HELD_ORDERS_STACK.cards[0]!
    const firstSection = firstCard.blocks.find((b) => b.kind === 'section')!
    const firstForm =
      firstSection.kind === 'section'
        ? firstSection.blocks.find((b) => b.kind === 'form')
        : undefined
    if (firstForm?.kind !== 'form') {
      throw new Error('Expected starter form in HELD_ORDERS_STACK')
    }

    const blockPlan = buildDuplicateSelectionPatch(HELD_ORDERS_STACK, {
      kind: 'block',
      cardId: firstCard.id,
      blockId: 'orders-table',
    })
    expect(blockPlan).toBeDefined()
    const applied = applyStackPatch(HELD_ORDERS_STACK, blockPlan!.patch)
    expect(applied.ok).toBe(true)

    const fieldPlan = buildDuplicateSelectionPatch(HELD_ORDERS_STACK, {
      kind: 'field',
      cardId: firstCard.id,
      formId: firstForm.id,
      fieldId: firstForm.fields[0]!.id,
    })
    expect(fieldPlan).toBeDefined()
    const fieldApplied = applyStackPatch(HELD_ORDERS_STACK, fieldPlan!.patch)
    expect(fieldApplied.ok).toBe(true)

    const cardPlan = buildDuplicateSelectionPatch(HELD_ORDERS_STACK, {
      kind: 'card',
      cardId: firstCard.id,
    })
    expect(cardPlan?.nextCardId).toBeDefined()
    const cardApplied = applyStackPatch(HELD_ORDERS_STACK, cardPlan!.patch)
    expect(cardApplied.ok).toBe(true)
    if (cardApplied.ok) {
      expect(cardApplied.spec.cards).toHaveLength(3)
      expect(lintStackSpec(cardApplied.spec)).toEqual([])
    }
  })

  it('provides unique, pre-configured JD Edwards field presets for quick form authoring', () => {
    expect(JDE_FIELD_PRESETS.length).toBeGreaterThanOrEqual(8)
    const ids = JDE_FIELD_PRESETS.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
    const dcto = JDE_FIELD_PRESETS.find((p) => p.id === 'dcto')
    expect(dcto?.field.kind).toBe('select')
    expect(dcto?.field.options?.length).toBeGreaterThanOrEqual(3)
  })

  it('records live Run-mode JD Edwards call traces for reads, dry-run writes, and errors', async () => {
    const { client } = createFakeOrchestrationClient(() => ({
      jde__status: 'SUCCESS',
      ServiceRequest1: {
        fs_DATABROWSE_F4201: {
          data: { gridData: { rowset: [{ F4201_DOCO: 101 }, { F4201_DOCO: 102 }] } },
        },
      },
    }))
    const base: EnterpriseOne = {
      user: { userId: 'BA_USER', environment: 'JDV920' },
      client,
    }
    const traces: SimulatorCallTrace[] = []
    const wrapped = wrapSimulatedEnterpriseOne(
      base,
      { ...defaultSimulatorConfig(base), network: 'dryRun' },
      new Set(['ORCH_WRITE']),
      (entry) => traces.push(entry),
      undefined,
      new Set(['ORCH_READ']),
    )

    await wrapped.client.invoke('ORCH_READ', { branch: '30' }, { mode: 'read' })
    await wrapped.client.invoke('ORCH_WRITE', { order: '101' })

    expect(traces).toHaveLength(2)
    expect(traces[0]?.status).toBe('ok')
    expect(traces[0]?.mode).toBe('read')
    expect(traces[0]?.rowCount).toBe(2)
    expect(traces[1]?.status).toBe('dryRun')
    expect(traces[1]?.mode).toBe('write')
  })

  it('builds 1-click preflight Quick Fixes that clear MUTATION_WITHOUT_CONFIRM and INVALID_LINK', () => {
    const withoutMsg = {
      ...HELD_ORDERS_STACK,
      orchestrations: {
        ...HELD_ORDERS_STACK.orchestrations,
        releaseHold: {
          ...HELD_ORDERS_STACK.orchestrations.releaseHold!,
          confirmMessage: undefined,
        },
      },
    }
    const added = applyStackPatch(withoutMsg, {
      op: 'addCardAction',
      cardId: withoutMsg.cards[1]!.id,
      button: {
        id: 'btn-unconfirmed-release',
        label: 'Quick release',
        actions: [{ type: 'callOrchestration', binding: 'releaseHold', inputs: {} }],
      },
    })
    expect(added.ok).toBe(true)
    if (!added.ok) {
      return
    }
    const confirmFinding = lintStackSpec(added.spec).find(
      (f) => f.code === 'MUTATION_WITHOUT_CONFIRM',
    )
    expect(confirmFinding).toBeDefined()
    const confirmFix = buildQuickFixForFinding(added.spec, confirmFinding!)
    expect(confirmFix).toBeDefined()
    const afterConfirm = applyStackPatch(added.spec, confirmFix!.patch)
    expect(afterConfirm.ok).toBe(true)
    if (afterConfirm.ok) {
      expect(lintStackSpec(afterConfirm.spec)).toEqual([])
    }

    const badLinkSpec = {
      ...HELD_ORDERS_STACK,
      meta: { ...HELD_ORDERS_STACK.meta, docUrl: 'javascript:alert(1)' },
    }
    const linkFinding = lintStackSpec(badLinkSpec).find((f) => f.code === 'INVALID_LINK')
    expect(linkFinding).toBeDefined()
    const linkFix = buildQuickFixForFinding(badLinkSpec, linkFinding!)
    expect(linkFix).toBeDefined()
    const afterLink = applyStackPatch(badLinkSpec, linkFix!.patch)
    expect(afterLink.ok).toBe(true)
    if (afterLink.ok) {
      expect(lintStackSpec(afterLink.spec)).toEqual([])
    }
  })

  it('finds clickable Used-by dependency references for orchestrations, scripts, and state keys', () => {
    const queryUsages = findResourceUsages(HELD_ORDERS_STACK, {
      kind: 'orchestration',
      key: 'listHeldOrders',
    })
    expect(queryUsages.length).toBeGreaterThanOrEqual(2)
    expect(queryUsages.some((u) => u.label === 'When card opens')).toBe(true)

    const scriptUsages = findResourceUsages(HELD_ORDERS_STACK, {
      kind: 'script',
      scriptId: 'summarizeHeldTotal',
    })
    expect(scriptUsages.length).toBeGreaterThanOrEqual(1)
    expect(scriptUsages[0]?.selection.kind).toBe('action')

    const fieldUsages = findResourceUsages(HELD_ORDERS_STACK, {
      kind: 'stateKey',
      stateKey: 'branchPlant',
    })
    expect(fieldUsages.length).toBeGreaterThanOrEqual(1)
  })
})

describe('World-class JD Edwards Page Builder capabilities', () => {
  it('formats and auto-detects 6-digit JD Edwards Julian dates (CYYDDD)', () => {
    expect(formatJdeJulianDate(126101)).toBe('04/11/2026')
    expect(formatJdeJulianDate('099365')).toBe('12/31/1999')
    expect(formatCellValue(126101, 'jdeJulian')).toBe('04/11/2026')
    expect(inferColumnFormat('F4201_TRDJ', [126101, 126115])).toBe('jdeJulian')
    expect(inferColumnFormat('F4201_DOCO', [126101])).toBe('text')
  })

  it('evaluates JD Edwards F95921 role predicates (hasRole)', () => {
    const pred = { op: 'hasRole' as const, role: 'AR_MGR' }
    expect(evaluatePredicate(pred, { state: {}, user: { userId: 'A' }, roles: ['*ALL'] })).toBe(
      true,
    )
    expect(evaluatePredicate(pred, { state: {}, user: { userId: 'A' }, roles: ['ar_mgr'] })).toBe(
      true,
    )
    expect(evaluatePredicate(pred, { state: {}, user: { userId: 'A' }, roles: ['CLERK'] })).toBe(
      false,
    )
    expect(evaluatePredicate(pred, { state: {}, user: { userId: 'A' } })).toBe(false)
  })

  it('wires JDE Visual Assist (F0101) and custom UDC (F0005) lookup presets cleanly', () => {
    const vaPreset = JDE_VISUAL_ASSIST_PRESETS.find((p) => p.id === 'va-f0101')!
    const vaPlan = buildJdeLookupPresetPatches(
      HELD_ORDERS_STACK,
      'search',
      'filters-form',
      vaPreset,
    )
    let current = HELD_ORDERS_STACK
    for (const patch of vaPlan.patches) {
      const res = applyStackPatch(current, patch)
      expect(res.ok).toBe(true)
      if (res.ok) {
        current = res.spec
      }
    }
    expect(current.orchestrations.vaAddressBook?.name).toBe('E1STACKS_ORCH_VA_F0101')
    expect(lintStackSpec(current)).toEqual([])

    const udcPreset = createCustomUdcPreset('00', 'ST', 'State')
    const udcPlan = buildJdeLookupPresetPatches(current, 'search', 'filters-form', udcPreset)
    for (const patch of udcPlan.patches) {
      const res = applyStackPatch(current, patch)
      expect(res.ok).toBe(true)
      if (res.ok) {
        current = res.spec
      }
    }
    expect(current.orchestrations.udc_00_ST?.name).toBe('E1STACKS_ORCH_UDC_F0005')
    expect(lintStackSpec(current)).toEqual([])
  })

  it('computes semantic diffs for JDV → JPY → JPD promotion governance', () => {
    const renamed = applyStackPatch(HELD_ORDERS_STACK, {
      op: 'setMeta',
      title: 'Updated Hold Release',
    })
    expect(renamed.ok).toBe(true)
    if (!renamed.ok) {
      return
    }
    const layoutDiff = diffStackSpecs(HELD_ORDERS_STACK, renamed.spec)
    expect(layoutDiff.hasChanges).toBe(true)
    expect(layoutDiff.highestRisk).toBe('low')
    expect(layoutDiff.mutationChanges).toBe(0)

    const addedMut = applyStackPatch(HELD_ORDERS_STACK, {
      op: 'setOrchestration',
      key: 'cancelOrder',
      binding: {
        name: 'ORCH_CANCEL_SO',
        label: 'Cancel Order',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmMessage: 'Cancel order?',
      },
    })
    expect(addedMut.ok).toBe(true)
    if (!addedMut.ok) {
      return
    }
    const mutDiff = diffStackSpecs(HELD_ORDERS_STACK, addedMut.spec)
    expect(mutDiff.highestRisk).toBe('high')
    expect(mutDiff.mutationChanges).toBe(1)
  })

  it('generates a preflight-clean 2-card Master-Detail app directly from a live AIS reply', () => {
    const shape = detectReplyShape({
      ServiceRequest1: {
        fs_DATABROWSE_F4201: {
          data: {
            gridData: {
              rowset: [
                {
                  F4201_DOCO: '880412',
                  F4201_DCTO: 'SO',
                  F4201_OTOT: 14850.5,
                  F4201_TRDJ: 126101,
                  F4201_USER: 'JDE',
                  F4201_PID: 'P4210',
                },
              ],
            },
          },
        },
      },
    })
    const spec = buildMasterDetailStackFromReply({
      title: 'Sales Order Workbench',
      lookupName: 'ORCH_GET_ORDERS',
      lookupInputs: [{ name: 'Branch_Plant' }],
      replyShape: shape,
      mutationName: 'ORCH_RELEASE_ORDER',
      mutationInputs: [{ name: 'F4201_DOCO' }, { name: 'Release_Reason' }],
    })
    expect(spec.cards.length).toBe(2)
    expect(lintStackSpec(spec)).toEqual([])
    const tableBlock = spec.cards[0]?.blocks.find((b) => b.kind === 'table')
    expect(tableBlock?.kind).toBe('table')
    if (tableBlock?.kind === 'table') {
      const keys = tableBlock.columns.map((c) => c.key)
      expect(keys).toContain('F4201_DOCO')
      expect(keys).not.toContain('F4201_USER')
      expect(tableBlock.columns.find((c) => c.key === 'F4201_TRDJ')?.format).toBe('jdeJulian')
    }
  })

  it('copies and moves blocks across cards and indexes them for the ⌘K command palette', () => {
    const targetCardId = HELD_ORDERS_STACK.cards[1]!.id
    const copyPlan = buildTransferBlockToCardPatches(
      HELD_ORDERS_STACK,
      'search',
      'filters-section',
      targetCardId,
      'copy',
    )
    expect(copyPlan).toBeDefined()
    let copied = HELD_ORDERS_STACK
    for (const patch of copyPlan!.patches) {
      const res = applyStackPatch(copied, patch)
      expect(res.ok).toBe(true)
      if (res.ok) {
        copied = res.spec
      }
    }
    expect(lintStackSpec(copied)).toEqual([])
    expect(copied.cards[1]?.blocks.length).toBe(HELD_ORDERS_STACK.cards[1]!.blocks.length + 1)

    const items = collectCommandPaletteItems(HELD_ORDERS_STACK)
    const matches = filterPaletteItems(items, 'held orders')
    expect(matches.length).toBeGreaterThanOrEqual(2)
    const promoteMatches = filterPaletteItems(items, 'promote')
    expect(promoteMatches.some((m) => m.actionId === 'publish')).toBe(true)
  })

  it('hydrates live JDE F95921 roles with top.getRole fallback and extracts referenced spec roles', async () => {
    expect(
      extractRolesFromF95921Reply({
        ServiceRequest1: {
          fs_DATABROWSE_F95921: {
            data: {
              gridData: {
                rowset: [
                  { F95921_RLTOROLE: ' ar_mgr ' },
                  { F95921_RLTOROLE: 'BUYER' },
                  { F95921_RLTOROLE: 'AR_MGR' },
                ],
              },
            },
          },
        },
      }),
    ).toEqual(['AR_MGR', 'BUYER'])

    const live = createFakeOrchestrationClient((call) => {
      if (call.orchestration === DEFAULT_USER_ROLES_ORCHESTRATION) {
        return {
          rowset: [{ F95921_RLTOROLE: 'CREDIT_SUPV' }, { F95921_RLTOROLE: 'CLERK' }],
        }
      }
      throw new Error(`Unexpected ${call.orchestration}`)
    })
    const liveRes = await loadJdeUserRoles({ user: { userId: 'E1ANALYST' }, client: live.client })
    expect(liveRes).toEqual({ roles: ['CREDIT_SUPV', 'CLERK'], source: 'f95921' })

    const fallback = createFakeOrchestrationClient(() => {
      throw new Error('Orchestration not deployed')
    })
    const fallbackRes = await loadJdeUserRoles({
      user: { userId: 'E1ANALYST', role: 'plant30_mgr' },
      client: fallback.client,
    })
    expect(fallbackRes).toEqual({ roles: ['PLANT30_MGR'], source: 'host' })

    const roleGated = applyStackPatch(HELD_ORDERS_STACK, {
      op: 'updateActionButton',
      cardId: 'search',
      blockId: 'filters-form',
      buttonId: 'run-search',
      patch: { visible: { op: 'hasRole', role: 'AR_MGR' } },
    })
    expect(roleGated.ok).toBe(true)
    if (roleGated.ok) {
      expect(collectSpecReferencedRoles(roleGated.spec)).toEqual(['AR_MGR'])
    }
  })

  it('auto-fixes multiple safe preflight findings in a single undoable pass', () => {
    const broken = structuredClone(HELD_ORDERS_STACK) as any
    broken.meta.docUrl = 'javascript:alert(1)'
    delete broken.orchestrations.releaseHold.confirmMessage
    broken.cards[1].blocks[1].blocks[0].actions[0].actions[0].confirm = false
    const findings = lintStackSpec(broken)
    expect(findings.length).toBeGreaterThanOrEqual(2)
    const fixed = applyAutoFixAllFindings(broken, findings)
    expect(fixed.fixedCount).toBeGreaterThanOrEqual(2)
    expect(lintStackSpec(fixed.spec)).toEqual([])
  })

  it('builds AIS v2 Data Service payloads and blocks Data Service on mutation bindings', () => {
    const payload = buildDataServicePayload(
      {
        targetName: 'f4201',
        targetType: 'table',
        maxPageSize: 50,
        returnControlIDs: 'F4201.DOCO|F4201.OTOT',
        queryConditions: [{ field: 'MCU', operator: 'EQUAL', valueInput: 'branchPlant' }],
      },
      { branchPlant: '00030' },
    )
    expect(payload.targetName).toBe('F4201')
    expect(payload.dataServiceType).toBe('BROWSE')
    expect(payload.maxPageSize).toBe('50')

    const bad = structuredClone(HELD_ORDERS_STACK) as any
    bad.orchestrations.releaseHold.dataService = { targetName: 'F4201', targetType: 'table' }
    expect(lintStackSpec(bad).some((f) => f.code === 'DATASERVICE_ON_MUTATION')).toBe(true)
  })

  it('formats JDE decimal-shifted numbers (CDEC), multi-currency CRCD, and live formula KPI rollups', () => {
    expect(formatCellValue(1485050, 'currency', { decimalShift: 2, currencyCode: 'USD' })).toBe(
      '$14,850.50',
    )
    expect(formatCellValue(940050, 'currency', { decimalShift: 2, currencyCode: 'EUR' })).toBe(
      '€9,400.50',
    )
    expect(formatCellValue(4500000, 'number', { decimalShift: 4 })).toBe('450')
    expect(
      computeMetricValue(
        [
          { quantity: 10, unitPrice: 145.5 },
          { quantity: 2, unitPrice: 50 },
        ],
        'sum',
        undefined,
        { op: 'mul', leftKey: 'quantity', rightKey: 'unitPrice' },
      ),
    ).toBe(1555)
  })

  it('detects live JDE binding schema drift and builds deterministic OMW transfer manifests', async () => {
    const driftedClient = createFakeOrchestrationClient(() => ({
      ServiceRequest1: {
        fs_DATABROWSE_F4201: {
          data: {
            gridData: {
              rowset: [{ F4201_DOCO: '880412', F4201_DCTO: 'SO', F4201_CRCD: 'EUR' }],
            },
          },
        },
      },
    }))
    const reports = await checkStackBindingDrift(HELD_ORDERS_STACK, {
      user: { userId: 'E1ANALYST' },
      client: driftedClient.client,
    })
    expect(reports.length).toBe(1)
    expect(reports[0]?.status).toBe('drift')
    expect(reports[0]?.missingColumns).toContain('F4201_OTOT')
    expect(reports[0]?.newColumns.some((c) => c.key === 'F4201_CRCD')).toBe(true)

    const manifest = buildOmwTransferManifest(HELD_ORDERS_STACK, '1.2.0')
    expect(manifest.productCode).toBe('55')
    expect(manifest.readOrchestrations).toEqual(['DEMO_ORCH_HELD_ORDERS_GET'])
    expect(manifest.writeOrchestrations).toEqual(['DEMO_ORCH_RELEASE_HOLD'])
    expect(manifest.preflightPassed).toBe(true)
  })

  it('supports AIS Data Service default filter values, categorized variable previews, and indexed block inserts', () => {
    const dsPayload = buildDataServicePayload(
      {
        targetName: 'F4201',
        targetType: 'table',
        queryConditions: [
          { field: 'MCU', operator: 'EQUAL', valueInput: 'branch', defaultValue: '00030' },
          { field: 'F4201.HOLD', operator: 'NOT_EQUAL', valueInput: 'hold' },
        ],
      },
      { hold: 'C1' },
    )
    const query = dsPayload.query as {
      readonly condition: readonly { readonly controlId: string }[]
    }
    expect(query.condition).toHaveLength(2)
    expect(query.condition[0]?.controlId).toBe('F4201.MCU')
    expect(query.condition[1]?.controlId).toBe('F4201.HOLD')

    const bindables = collectBindableValues(HELD_ORDERS_STACK, undefined, {
      branchPlant: '00030',
      selectedOrder: { F4201_DOCO: 880412 },
    })
    const branchOpt = bindables.find((b) => b.key === 'branchPlant')
    expect(branchOpt?.category).toBe('Form fields')
    expect(branchOpt?.valuePreview).toBe('00030')
    expect(
      findUnknownTemplateTokens(
        'Release {{selectedOrder.F4201_DOCO}} for {{badKey}}',
        HELD_ORDERS_STACK,
      ),
    ).toEqual(['badKey'])

    const inserted = applyStackPatch(HELD_ORDERS_STACK, {
      op: 'addBlock',
      cardId: HELD_ORDERS_STACK.cards[0]!.id,
      index: 0,
      block: { kind: 'banner', id: 'top-note', tone: 'info', message: 'Inserted at top' },
    })
    expect(inserted.ok).toBe(true)
    if (inserted.ok) {
      expect(inserted.spec.cards[0]?.blocks[0]?.id).toBe('top-note')
    }
  })

  it('explains JD Edwards AIS error codes, blank inputs, and timeouts with matching binding keys', () => {
    const mcuErr = explainJdeCallFailure({
      orchestration: 'DEMO_ORCH_HELD_ORDERS_GET',
      status: 'error',
      inputs: { inputs: [{ name: 'Branch_Plant', value: '999' }] },
      errorMessage: 'Error 032E: Branch Plant Invalid',
      spec: HELD_ORDERS_STACK,
    })
    expect(mcuErr?.bindingKey).toBe('listHeldOrders')
    expect(mcuErr?.summary).toContain('Branch / Plant')

    const blankErr = explainJdeCallFailure({
      orchestration: 'DEMO_ORCH_RELEASE_HOLD',
      status: 'error',
      inputs: { inputs: [{ name: 'Order_Number', value: '' }] },
      errorMessage: 'AIS request failed',
      spec: HELD_ORDERS_STACK,
    })
    expect(blankErr?.emptyInputs).toEqual(['Order_Number'])
    expect(blankErr?.bindingKey).toBe('releaseHold')

    const timeoutErr = explainJdeCallFailure({
      orchestration: 'DEMO_ORCH_RELEASE_HOLD',
      status: 'unknown',
      inputs: {},
      spec: HELD_ORDERS_STACK,
    })
    expect(timeoutErr?.summary).toContain('timed out')
  })

  it('exports native Excel .xlsx preserving JDE leading zeros as text and amounts as numbers', async () => {
    const bytes = await buildTableXlsxBytes(
      'Held Orders',
      [
        { key: 'F4201_MCU', label: 'Branch' },
        { key: 'F4201_LITM', label: 'Item' },
        { key: 'F4201_OTOT', label: 'Total', format: 'currency', decimalShift: 2 },
      ],
      [{ F4201_MCU: '00030', F4201_LITM: '00240118', F4201_OTOT: 1485050 }],
    )
    const XLSX = await import('xlsx')
    const wb = XLSX.read(bytes, { type: 'array' })
    const sheet = wb.Sheets['Held Orders']!
    expect(sheet.A2?.t).toBe('s')
    expect(sheet.A2?.v).toBe('00030')
    expect(sheet.B2?.t).toBe('s')
    expect(sheet.B2?.v).toBe('00240118')
    expect(sheet.C2?.t).toBe('n')
    expect(sheet.C2?.v).toBe(14850.5)
  })

  it('fuzzy-maps messy spreadsheet headers cleanly', () => {
    const suggested = suggestColumnMapping(
      ['SO #', 'Ord Type', 'Hold Reason', 'Extra'],
      ['Order', 'Type', 'Reason'],
    )
    expect(suggested).toEqual({ Order: 'SO #', Type: 'Ord Type', Reason: 'Hold Reason' })
    const normalized = applyColumnMapping(
      [{ 'SO #': '880412', 'Ord Type': 'SO', 'Hold Reason': 'Approved' }],
      suggested,
    )
    expect(normalized[0]?.Order).toBe('880412')
    expect(normalized[0]?.Type).toBe('SO')
    expect(normalized[0]?.Reason).toBe('Approved')
  })

  it('scaffolds UX One Alert-Analyze-Act workspace with per-metric row filter and 60s refresh', () => {
    const uxOneTpl = STACK_TEMPLATES.find((t) => t.id === 'ux-one-workspace')!
    const spec = uxOneTpl.build(new Set())
    expect(lintStackSpec(spec).filter((f) => f.severity === 'error')).toEqual([])
    expect(spec.cards[0]?.refreshSeconds).toBe(60)
    const metrics = spec.cards[0]?.blocks.find((b) => b.kind === 'metrics')
    if (metrics?.kind !== 'metrics') {
      throw new Error('Expected metrics block')
    }
    expect(metrics.items[0]?.warningThreshold).toBe(2)
    const creditItem = metrics.items.find((i) => i.id === 'w-credit-filter')!
    expect(creditItem.where).toBeDefined()
    const sampleRows = [
      { F4201_DOCO: '240118', F4201_HOLD: 'C1' },
      { F4201_DOCO: '240119', F4201_HOLD: 'H2' },
    ]
    const filtered = sampleRows.filter((row) =>
      evaluatePredicate(creditItem.where!, { state: {}, user: { userId: 'TEST' }, item: row }),
    )
    expect(filtered).toHaveLength(1)
    expect(filtered[0]?.F4201_DOCO).toBe('240118')
  })

  it('humanizes expanded JDE Finance/Inventory/Purchasing columns and auto-wires sibling CRCD currencyKey', () => {
    const reply = {
      fs_DATABROWSE_F03B11: {
        data: {
          gridData: {
            rowset: [
              {
                F03B11_DOC: '90012',
                F03B11_DCT: 'RI',
                F03B11_AG: 125000,
                F03B11_AAP: 45000,
                F03B11_CRCD: 'EUR',
                F03B11_DDJ: 126345,
                F41021_PQOH: 180,
              },
            ],
          },
        },
      },
    }
    const shape = detectReplyShape(reply)
    expect(shape.rowCount).toBe(1)
    const cols = toDetectedTableColumns(shape.columns)
    const gross = cols.find((c) => c.key === 'F03B11_AG')
    const due = cols.find((c) => c.key === 'F03B11_DDJ')
    const onHand = cols.find((c) => c.key === 'F41021_PQOH')
    expect(gross?.label).toBe('Gross Amount')
    expect(gross?.format).toBe('currency')
    expect(gross?.currencyKey).toBe('F03B11_CRCD')
    expect(due?.label).toBe('Due Date')
    expect(due?.format).toBe('jdeJulian')
    expect(onHand?.label).toBe('Qty On Hand')
  })

  it('tracks editable grid baselines and modified row indices and restores them with revertTableEdits', () => {
    const multiTpl = STACK_TEMPLATES.find((t) => t.id === 'multi-line-entry')!
    const spec = multiTpl.build(new Set())
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = {
      user: { userId: 'TEST' },
      client,
    }
    session.sync(spec, e1)
    expect(session.snapshot.dirtyTablePaths).toEqual([])
    const initialQty = (session.snapshot.state.lines as Record<string, unknown>[])[0]?.UORG
    session.updateTableCell('lines', 0, 'UORG', '99')
    expect(session.snapshot.dirtyTablePaths).toContain('lines')
    expect(session.snapshot.editedTableRows.lines).toEqual([0])
    expect((session.snapshot.state.lines as Record<string, unknown>[])[0]?.UORG).toBe('99')
    session.revertTableEdits('lines')
    expect(session.snapshot.dirtyTablePaths).toEqual([])
    expect(session.snapshot.editedTableRows.lines).toBeUndefined()
    expect((session.snapshot.state.lines as Record<string, unknown>[])[0]?.UORG).toBe(initialQty)
  })

  it('supports card refreshSeconds patching, warns when onEnter is missing, and supports labeled history jumps', () => {
    const patched = applyStackPatch(HELD_ORDERS_STACK, {
      op: 'updateCard',
      cardId: HELD_ORDERS_STACK.cards[1]!.id,
      refreshSeconds: 30,
    })
    expect(patched.ok).toBe(true)
    if (!patched.ok) {
      throw new Error('Expected updateCard refreshSeconds to succeed')
    }
    expect(patched.spec.cards[1]?.refreshSeconds).toBe(30)
    expect(lintStackSpec(patched.spec).some((f) => f.code === 'CARD_REFRESH_NO_ONENTER')).toBe(true)

    let h = createHistory('v0', 'Opened stack')
    h = pushHistory(h, 'v1', 'Added table block')
    h = pushHistory(h, 'v2', 'Added column "Order"')
    h = pushHistory(h, 'v3', 'Updated card')
    expect(h.presentLabel).toBe('Updated card')
    expect(h.pastLabels).toEqual(['Opened stack', 'Added table block', 'Added column "Order"'])

    h = jumpToPastHistory(h, 1)
    expect(h.present).toBe('v1')
    expect(h.presentLabel).toBe('Added table block')
    expect(h.futureLabels).toEqual(['Added column "Order"', 'Updated card'])

    h = jumpToFutureHistory(h, 1)
    expect(h.present).toBe('v3')
    expect(h.presentLabel).toBe('Updated card')

    h = undoHistory(h)
    expect(h.present).toBe('v2')
    h = redoHistory(h)
    expect(h.present).toBe('v3')

    // Rapid consecutive edits on the same field coalesce into one clean undo step
    let typing = createHistory('Lots', 'Opened stack')
    typing = pushHistory(
      typing,
      'Lots &',
      'Renamed card · "Lots" → "Lots &"',
      'card:c1:title',
      1000,
    )
    typing = pushHistory(
      typing,
      'Lots & QA',
      'Renamed card · "Lots &" → "Lots & QA"',
      'card:c1:title',
      1300,
    )
    expect(typing.past).toEqual(['Lots'])
    expect(typing.present).toBe('Lots & QA')
    expect(typing.presentLabel).toBe('Renamed card · "Lots" → "Lots & QA"')
    // A pause longer than 1.2s starts a fresh history entry
    typing = pushHistory(
      typing,
      'Lots & QA Review',
      'Renamed card · "Lots & QA" → "Lots & QA Review"',
      'card:c1:title',
      3000,
    )
    expect(typing.past).toEqual(['Lots', 'Lots & QA'])
    // Undo clears the coalesce key so a subsequent edit always records a new step
    typing = undoHistory(typing)
    typing = pushHistory(
      typing,
      'Lots & QA 2',
      'Renamed card · "Lots & QA" → "Lots & QA 2"',
      'card:c1:title',
      3100,
    )
    expect(typing.past).toEqual(['Lots', 'Lots & QA'])
  })

  it('evaluates $today relative dates in ISO and JDE Julian and emits AIS Data Service MATCH_ANY + orderBy', () => {
    const fixedClock = new Date(2026, 11, 11) // 2026-12-11 → JDE Julian 126345
    expect(formatRelativeDate(0, 'iso', fixedClock)).toBe('2026-12-11')
    expect(formatRelativeDate(0, 'jdeJulian', fixedClock)).toBe('126345')
    expect(formatRelativeDate(-7, 'iso', fixedClock)).toBe('2026-12-04')
    expect(
      evaluateExpr(
        { $today: { offsetDays: 7, format: 'jdeJulian' } },
        { state: {}, user: { userId: 'TEST' }, now: fixedClock },
      ),
    ).toBe('126352')
    expect(
      evaluateExpr(
        { $template: 'As of {{today}} ({{today.julian}})' },
        { state: {}, user: { userId: 'TEST' }, now: fixedClock },
      ),
    ).toBe('As of 2026-12-11 (126345)')

    const payload = buildDataServicePayload(
      {
        targetName: 'F4201',
        targetType: 'table',
        matchType: 'MATCH_ANY',
        queryConditions: [
          { field: 'HOLD', operator: 'EQUAL', valueInput: 'h1' },
          { field: 'HOLD', operator: 'EQUAL', valueInput: 'h2' },
        ],
        orderBy: [{ field: 'TRDJ', direction: 'DESC' }],
      },
      { h1: 'C1', h2: 'M1' },
    )
    const query = payload.query as {
      matchType: string
      condition: unknown[]
      orderBy: { column: string; direction: string }[]
    }
    expect(query.matchType).toBe('MATCH_ANY')
    expect(query.condition).toHaveLength(2)
    expect(query.orderBy).toEqual([{ column: 'F4201.TRDJ', direction: 'DESC' }])
  })

  it('parses Excel TSV clipboard paste into editable grids with auto-append and single-click revert', () => {
    expect(parseClipboardGrid('plain text')).toBeUndefined()
    const matrix = parseClipboardGrid('ITEM-1\t10\t125.00\r\nITEM-2\t5\t80.50\r\n')
    expect(matrix).toEqual([
      ['ITEM-1', '10', '125.00'],
      ['ITEM-2', '5', '80.50'],
    ])

    const multiTpl = STACK_TEMPLATES.find((t) => t.id === 'multi-line-entry')!
    const spec = multiTpl.build(new Set())
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    const { client } = createFakeOrchestrationClient(() => ({}))
    session.sync(spec, { user: { userId: 'TEST' }, client })

    const pasted = session.pasteTableCells({
      rowsPath: 'lines',
      startRow: 0,
      columnKeys: ['LITM', 'UORG', 'UPRC'],
      matrix: matrix!,
      allowAddRow: true,
    })
    expect(pasted).toBe(2)
    const lines = session.snapshot.state.lines as Record<string, unknown>[]
    expect(lines).toHaveLength(2)
    expect(lines[0]?.LITM).toBe('ITEM-1')
    expect(lines[1]?.LITM).toBe('ITEM-2')
    expect(session.snapshot.editedTableRows.lines).toEqual([0, 1])

    session.revertTableEdits('lines')
    expect((session.snapshot.state.lines as Record<string, unknown>[]).length).toBe(1)
  })

  it('evaluates JDE QBE per-column filter operators across table rows', () => {
    expect(matchesQbeFilter('C1', '=c1')).toBe(true)
    expect(matchesQbeFilter('C1', '!=H2')).toBe(true)
    expect(matchesQbeFilter('C1', '<>C1')).toBe(false)
    expect(matchesQbeFilter(14850.5, '>10000')).toBe(true)
    expect(matchesQbeFilter(8420, '>10000')).toBe(false)
    expect(matchesQbeFilter('Buckeye Stamping', '*stamp*')).toBe(true)

    const rows = [
      { DOCO: '240118', MCU: '00030', HOLD: 'C1', OTOT: 14850.5 },
      { DOCO: '240145', MCU: '00040', HOLD: 'M1', OTOT: 8420 },
      { DOCO: '240199', MCU: '00030', HOLD: 'C1', OTOT: 4200 },
    ]
    const cols = [
      { key: 'DOCO', label: 'Order' },
      { key: 'MCU', label: 'Branch' },
      { key: 'HOLD', label: 'Hold' },
      { key: 'OTOT', label: 'Total', format: 'currency' as const },
    ]
    const filtered = filterRowsByQbe(rows, cols, { MCU: '=00030', OTOT: '>10000' })
    expect(filtered).toHaveLength(1)
    expect(filtered[0]?.DOCO).toBe('240118')
  })

  it('traces static data lineage, flags unwired row readers, and diffs imported .stack.json files', () => {
    const lineage = analyzeStackDataFlow(HELD_ORDERS_STACK)
    expect(lineage.byStateKey.orders?.writers.length).toBeGreaterThan(0)
    expect(lineage.byStateKey.orders?.readers.length).toBeGreaterThan(0)
    expect(lineage.unwiredReads).toEqual([])

    const brokenSpec = {
      ...HELD_ORDERS_STACK,
      cards: HELD_ORDERS_STACK.cards.map((card, i) =>
        i === 0
          ? {
              ...card,
              blocks: [
                ...card.blocks,
                {
                  kind: 'table' as const,
                  id: 'orphan-tbl',
                  title: 'Orphan Table',
                  rowsPath: 'missingRowsKey',
                  columns: [{ key: 'id', label: 'ID' }],
                },
              ],
            }
          : card,
      ),
    }
    expect(lintStackSpec(brokenSpec).some((f) => f.code === 'UNWIRED_STATE_READ')).toBe(true)

    const incoming = {
      ...HELD_ORDERS_STACK,
      meta: { ...HELD_ORDERS_STACK.meta, title: 'Updated Held Orders' },
    }
    const analysis = analyzeImportedStackFile(JSON.stringify(incoming), [HELD_ORDERS_STACK])
    expect(analysis.ok).toBe(true)
    if (analysis.ok) {
      expect(analysis.existing?.meta.id).toBe(HELD_ORDERS_STACK.meta.id)
      expect(analysis.diff?.hasChanges).toBe(true)
    }
  })

  it('generates a runnable Spreadsheet Upload Stack from CSV/Excel headers with leading-zero preservation', () => {
    const spec = buildSpreadsheetUploadStack({
      filename: 'journal_entries.xlsx',
      headers: ['MCU', 'ANI', 'AA', 'DGJ'],
      sampleRows: [{ MCU: '00030', ANI: '30.1110', AA: 1250.5, DGJ: 126345 }],
      mutationName: 'ORCH_POST_JE',
    })
    expect(parseStackSpec(spec).ok).toBe(true)
    expect(lintStackSpec(spec).filter((f) => f.severity === 'error')).toEqual([])
    const table = spec.cards[0]?.blocks.find((b) => b.kind === 'table')
    if (table?.kind !== 'table') {
      throw new Error('Expected generated preview table')
    }
    expect(table.columns[0]?.required).toBe(true)
    expect(table.columns[0]?.format).toBeUndefined()
    expect(table.columns[2]?.format).toBe('currency')
    expect(table.columns[3]?.format).toBe('jdeJulian')
  })

  it('validates declarative editable grid cells and blocks bulk submission until errors are fixed', () => {
    const cols = [
      {
        key: 'LITM',
        label: 'Item',
        editable: true,
        editType: 'text' as const,
        required: true,
        maxLength: 10,
      },
      {
        key: 'UORG',
        label: 'Qty',
        editable: true,
        editType: 'number' as const,
        required: true,
        min: 1,
        max: 100,
      },
    ]
    expect(validateEditableCell(cols[0]!, '')).toContain('required')
    expect(validateEditableCell(cols[0]!, '12345678901')).toContain('10 characters')
    expect(validateEditableCell(cols[1]!, '0')).toContain('at least 1')
    expect(validateEditableCell(cols[1]!, '150')).toContain('at most 100')
    expect(validateEditableCell(cols[1]!, '12')).toBeUndefined()

    const errors = collectTableValidationErrors(cols, [{ LITM: '', UORG: '0' }])
    expect(errors).toHaveLength(2)

    const uploadSpec = buildSpreadsheetUploadStack({
      filename: 'orders.csv',
      headers: ['LITM', 'UORG'],
      sampleRows: [{ LITM: '', UORG: '10' }],
    })
    let invoked = 0
    const { client } = createFakeOrchestrationClient(() => {
      invoked += 1
      return { jde__status: 'SUCCESS' }
    })
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(uploadSpec, { user: { userId: 'TEST' }, client })
    const table = uploadSpec.cards[0]!.blocks.find((b) => b.kind === 'table')!
    if (table.kind !== 'table' || !table.bulkAction) {
      throw new Error('Expected bulk table')
    }
    session.runBulkAction(table.bulkAction, [{ LITM: '', UORG: '10' }])
    expect(invoked).toBe(0)
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.headline).toContain('1 invalid grid cell')
  })

  it('builds a sanitized Markdown support bundle and runs the automated edge-case smoke checklist', async () => {
    const report = buildSupportBundle({
      spec: HELD_ORDERS_STACK,
      user: { userId: 'JDEBA', environment: 'JDV920' },
      activeCardId: HELD_ORDERS_STACK.initialCard,
      activity: [
        {
          id: 1,
          timestamp: '2026-12-11T14:55:00.000Z',
          orchestration: 'DEMO_ORCH_HELD_ORDERS_GET',
          label: 'Load held orders',
          mode: 'query',
          status: 'failure',
          durationMs: 42,
          message: 'Error 032E: Branch Plant Invalid',
          inputsSummary: 'Branch_Plant=999',
        },
      ],
      notice: {
        status: 'failure',
        headline: 'Load held orders failed',
        guidance: 'Error 032E: Branch Plant Invalid',
      },
      activeFilters: { __qbe_orders: { F4201_HOLD: '=C1' } },
      timestamp: '2026-12-11T14:55:01.000Z',
    })
    expect(report).toContain('# E1 Stack Support Bundle')
    expect(report).toContain('JDV920')
    expect(report).toContain('Error 032E: Branch Plant Invalid')
    expect(report).toContain('__qbe_orders')

    const uxOneSpec = STACK_TEMPLATES.find((t) => t.id === 'ux-one-workspace')!.build(new Set())
    const { client } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS', rows: [] }))
    const smoke = await runStackSmokeChecklist(uxOneSpec, {
      user: { userId: 'JDEBA', environment: 'JDV920' },
      client,
    })
    expect(smoke.failed).toBe(0)
    expect(smoke.passed).toBeGreaterThanOrEqual(4)
  })

  it('groups table rows with formatted subtotals and computes donut ring share arcs', () => {
    const columns = [
      { key: 'F4201_HOLD', label: 'Hold' },
      { key: 'F4201_DOCO', label: 'Order', summary: 'count' as const },
      {
        key: 'F4201_OTOT',
        label: 'Order Total',
        format: 'currency' as const,
        summary: 'sum' as const,
      },
    ]
    const rows = [
      { F4201_HOLD: 'C1', F4201_DOCO: '240118', F4201_OTOT: 14850.5 },
      { F4201_HOLD: 'M1', F4201_DOCO: '240145', F4201_OTOT: 8420.0 },
      { F4201_HOLD: 'C1', F4201_DOCO: '240199', F4201_OTOT: 4200.0 },
    ]
    const groups = groupTableRows(rows, 'F4201_HOLD', columns)
    expect(groups).toHaveLength(2)
    expect(groups[0]?.label).toBe('C1')
    expect(groups[0]?.rows).toHaveLength(2)
    expect(groups[0]?.subtotals.F4201_DOCO).toBe('2')
    expect(groups[0]?.subtotals.F4201_OTOT).toBe('$19,050.50')
    expect(groups[1]?.label).toBe('M1')
    expect(groups[1]?.subtotals.F4201_OTOT).toBe('$8,420.00')

    const series = computeChartSeries(rows, {
      labelKey: 'F4201_HOLD',
      valueKey: 'F4201_OTOT',
      aggregate: 'sum',
      format: 'currency',
    })
    expect(series[0]?.sharePercent).toBeCloseTo(69.3, 1)
    expect(series[1]?.sharePercent).toBeCloseTo(30.7, 1)
    const arcs = computeDonutArcs(series, 2 * Math.PI * 44)
    expect(arcs).toHaveLength(2)
    expect(arcs[0]?.dashOffset).toBeCloseTo(0)
    expect(arcs[1]?.dashOffset).toBeLessThan(0)
  })

  it('auto-wires a pasted sample AIS reply JSON into a Table block and builds a CNC review runbook', () => {
    const sampleJson = JSON.stringify({
      ServiceRequest1: {
        fs_DATABROWSE_F4311: {
          data: {
            gridData: {
              rowset: [{ F4311_DOCO: '900101', F4311_MCU: '00030', F4311_AEXP: 5400.25 }],
            },
          },
        },
      },
    })
    const parsed = parseSampleAisJson(sampleJson)
    expect(parsed.error).toBeUndefined()
    expect(parsed.detected?.rowCount).toBe(1)
    expect(parsed.detected?.resultPath).toBe(
      'ServiceRequest1.fs_DATABROWSE_F4311.data.gridData.rowset',
    )

    const wired = applyDetectedOrchestrationToSpec(
      HELD_ORDERS_STACK,
      HELD_ORDERS_STACK.initialCard,
      'poLines',
      {
        name: 'ORCH_GET_PO_LINES',
        label: 'Purchase Order Lines',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: parsed.detected?.resultPath,
      },
      parsed.detected!,
    )
    expect(wired.blockId).toContain('tbl-')
    expect(wired.spec.orchestrations.poLines?.resultPath).toBe(
      'ServiceRequest1.fs_DATABROWSE_F4311.data.gridData.rowset',
    )
    expect(lintStackSpec(wired.spec).filter((f) => f.severity === 'error')).toEqual([])

    const runbook = buildCncRunbookMarkdown(
      HELD_ORDERS_STACK,
      '1.2.0',
      new Date('2026-12-11T15:00:00Z'),
    )
    expect(runbook).toContain('# JD Edwards Classic Page — CNC & Security Review Runbook')
    expect(runbook).toContain('DEMO_ORCH_HELD_ORDERS_GET')
    expect(runbook).toContain('DEMO_ORCH_RELEASE_HOLD')
    expect(runbook).toContain('OMW / UDO Transfer Checklist')
  })
})
