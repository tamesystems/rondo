// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vite-plus/test'

import { parseStackSpec, type StackPatch, type StackSpec } from '@tamesystems/rondo-stacks'

import { stripDataServiceAutoLoads } from './visual-studio-canvas.tsx'
import {
  applyStudioPatch,
  createInitialStudioState,
  describePatchLabel,
  jumpStudioHistory,
  jumpToPreflightFinding,
  patchCoalesceKey,
  stepLivePreviewRow,
  syncStudioState,
} from './visual-studio-state.ts'
import { commitCanvasInlineRename, connectFlowCardsPatch } from './visual-studio-workspace.tsx'

function sampleSpec(): StackSpec {
  const parsed = parseStackSpec({
    version: 1,
    initialCard: 'list',
    meta: { id: 'vs-hotspot-test', title: 'Orders App' },
    initialState: { rows: [{ id: 1 }, { id: 2 }, { id: 3 }] },
    orchestrations: {
      loadDs: {
        name: 'F4211',
        label: 'Load Orders',
        mode: 'query',
        dataService: { targetName: 'F4211', targetType: 'table' },
        inputFormat: 'inputs',
      },
      loadOrch: {
        name: 'ORCH_LOAD',
        label: 'Load Summary',
        mode: 'query',
        inputFormat: 'inputs',
      },
    },
    cards: [
      {
        id: 'list',
        title: 'Order List',
        onEnter: [
          { type: 'callOrchestration', binding: 'loadDs', inputs: {}, targetStateKey: 'rows' },
          { type: 'callOrchestration', binding: 'loadOrch', inputs: {}, targetStateKey: 'summary' },
        ],
        blocks: [
          {
            id: 'tbl1',
            kind: 'table',
            title: 'Orders',
            rowsPath: 'rows',
            columns: [{ key: 'id', label: 'Order #' }],
          },
        ],
      },
      {
        id: 'detail',
        title: 'Order Detail',
        blocks: [],
      },
    ],
  })
  if (!parsed.ok) {
    throw new Error(parsed.errors.join('; '))
  }
  return parsed.spec
}

describe('VisualStudio extracted hotspot characterization', () => {
  it('stripDataServiceAutoLoads strips only dataService onEnter calls while keeping orchestration calls', () => {
    const spec = sampleSpec()
    const stripped = stripDataServiceAutoLoads(spec)
    const onEnter = stripped.cards[0]?.onEnter ?? []
    expect(onEnter).toHaveLength(1)
    expect(onEnter[0]).toMatchObject({ type: 'callOrchestration', binding: 'loadOrch' })
  })

  it('commitCanvasInlineRename emits trimmed title patches and ignores blank input', () => {
    const applied: StackPatch[] = []
    let renders = 0
    commitCanvasInlineRename(
      { kind: 'block', cardId: 'list', blockId: 'tbl1', field: 'title' },
      '   ',
      (patch) => applied.push(patch),
      () => {
        renders += 1
      },
    )
    expect(applied).toEqual([])
    expect(renders).toBe(1)

    commitCanvasInlineRename(
      { kind: 'block', cardId: 'list', blockId: 'tbl1', field: 'title' },
      '  Open Orders  ',
      (patch) => applied.push(patch),
      () => {
        renders += 1
      },
    )
    expect(applied).toEqual([
      { op: 'updateBlock', cardId: 'list', blockId: 'tbl1', patch: { title: 'Open Orders' } },
    ])
  })

  it('stepLivePreviewRow wraps preview row index forward and backward cleanly', () => {
    const spec = sampleSpec()
    const st = createInitialStudioState()
    syncStudioState(st, spec)
    st.previewState = { rows: [{ id: 1 }, { id: 2 }, { id: 3 }] }
    st.previewRowIndex = 0

    stepLivePreviewRow(st, spec, 1)
    expect(st.previewRowIndex).toBe(1)
    stepLivePreviewRow(st, spec, 1)
    expect(st.previewRowIndex).toBe(2)
    stepLivePreviewRow(st, spec, 1)
    expect(st.previewRowIndex).toBe(0)
    stepLivePreviewRow(st, spec, -1)
    expect(st.previewRowIndex).toBe(2)
  })

  it('connectFlowCardsPatch creates a navigate action targeting the destination card', () => {
    const spec = sampleSpec()
    const patch = connectFlowCardsPatch(spec, 'list', 'detail', 'card')
    expect(patch.op).toBe('addCardAction')
    expect(JSON.stringify(patch)).toContain('"cardId":"list"')
    expect(JSON.stringify(patch)).toContain('"cardId":"detail"')
  })

  it('jumpStudioHistory, describePatchLabel, patchCoalesceKey, and jumpToPreflightFinding work coherently', () => {
    const spec = sampleSpec()
    const st = createInitialStudioState()
    syncStudioState(st, spec)
    let latest = spec
    const onChange = vi.fn((next: StackSpec) => {
      latest = next
    })
    const onRender = vi.fn()

    const renameCard: StackPatch = {
      op: 'updateCard',
      cardId: 'list',
      title: 'Updated Orders',
    }
    expect(describePatchLabel(renameCard, spec)).toContain('Order List')
    expect(patchCoalesceKey(renameCard)).toBe('updateCard:list:cardId,op,title')

    expect(applyStudioPatch(st, latest, renameCard, onChange, onRender)).toBe(true)
    expect(latest.cards[0]?.title).toBe('Updated Orders')
    expect(st.history.past.length).toBe(1)

    jumpStudioHistory(st, { kind: 'past', index: 0 }, onChange, onRender)
    expect(latest.cards[0]?.title).toBe('Order List')
    expect(st.history.future.length).toBe(1)

    jumpStudioHistory(st, { kind: 'future', index: 0 }, onChange, onRender)
    expect(latest.cards[0]?.title).toBe('Updated Orders')

    jumpToPreflightFinding(
      st,
      latest,
      {
        code: 'UNWIRED_STATE_READ',
        severity: 'warning',
        message: 'Unwired state read',
        location: 'cards.detail',
      },
      onRender,
    )
    expect(st.activeCardId).toBe('detail')
    expect(st.inspectorOpen).toBe(true)
  })
})
