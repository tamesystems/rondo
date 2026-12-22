// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  findActiveHotkeyButton,
  findActiveScanField,
  findBlockInTree,
  insertBlockIntoContainerSlot,
  lintStackSpec,
  parseStackSpec,
  resolveTabsBlockViewModel,
  StackRenderer,
  StackSession,
  type StackSpec,
} from './index.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

describe('Wave 1.4 — in-card tabs container block with live countExpr badges', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  function makeTabsSpec(): StackSpec {
    return {
      version: 1,
      meta: { id: 'w14-tabs', title: 'PO Receipts' },
      orchestrations: {
        loadOpen: { name: 'ORCH_LOAD', label: 'Load Open', mode: 'query', inputFormat: 'inputs' },
      },
      initialState: {
        openLines: [
          { lineNo: '1', item: '00500' },
          { lineNo: '2', item: '00501' },
        ],
        stagedLines: [{ lineNo: '1', item: '00500', qty: 3 }],
        openScan: '',
        stagedScan: '',
      },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Receive',
          onEnter: [{ type: 'callOrchestration', binding: 'loadOpen', inputs: {} }],
          blocks: [
            {
              kind: 'tabs',
              id: 'doc-tabs',
              tabs: [
                {
                  key: 'open',
                  label: 'Open Lines',
                  countExpr: { $count: 'openLines' },
                  blocks: [
                    {
                      kind: 'form',
                      id: 'f-open',
                      fields: [
                        {
                          id: 'scan-open',
                          kind: 'scan',
                          label: 'Scan Open',
                          stateKey: 'openScan',
                          required: true,
                        },
                      ],
                      actions: [{ id: 'act-open', label: 'Stage', hotkey: 'F2', actions: [] }],
                    },
                  ],
                },
                {
                  key: 'staged',
                  label: 'Staged',
                  countExpr: { $count: 'stagedLines' },
                  blocks: [
                    {
                      kind: 'form',
                      id: 'f-staged',
                      fields: [
                        {
                          id: 'scan-staged',
                          kind: 'scan',
                          label: 'Scan Staged',
                          stateKey: 'stagedScan',
                        },
                      ],
                      actions: [
                        { id: 'act-staged', label: 'Post Staged', hotkey: 'F2', actions: [] },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }
  }

  it('inherits recursive traversal, slot insertion, lint, and active-pane scan/hotkey scoping via block-descriptors', () => {
    const spec = makeTabsSpec()
    expect(parseStackSpec(spec).ok).toBe(true)
    expect(lintStackSpec(spec)).toEqual([])

    const blocks = spec.cards[0]!.blocks
    expect(findBlockInTree(blocks, 'f-staged')?.kind).toBe('form')

    const updated = insertBlockIntoContainerSlot(
      blocks,
      'doc-tabs',
      { kind: 'banner', id: 'added-ban', tone: 'info', message: 'Staged banner' },
      'staged',
    )
    expect(findBlockInTree(updated, 'added-ban')?.id).toBe('added-ban')

    const ctx = { state: spec.initialState, user: { userId: 'OP1' } }
    // Default active tab is 'open' -> scans and hotkeys MUST target ONLY the 'open' pane, never hidden 'staged' pane
    expect(findActiveScanField(blocks, ctx)?.id).toBe('scan-open')
    expect(findActiveHotkeyButton(blocks, 'F2', ctx)?.button.id).toBe('act-open')

    // Switching active tab to 'staged' scopes scans and hotkeys to 'staged'
    expect(findActiveScanField(blocks, ctx, { 'doc-tabs': 'staged' })?.id).toBe('scan-staged')
    expect(findActiveHotkeyButton(blocks, 'F2', ctx, { 'doc-tabs': 'staged' })?.button.id).toBe(
      'act-staged',
    )

    const tabsBlock = blocks[0]!
    if (tabsBlock.kind !== 'tabs') {
      throw new Error('expected tabs')
    }
    const vm = resolveTabsBlockViewModel(tabsBlock, ctx)
    expect(vm.activeKey).toBe('open')
    expect(vm.options).toEqual([
      { key: 'open', label: 'Open Lines', count: 2 },
      { key: 'staged', label: 'Staged', count: 1 },
    ])
  })

  it('renders W3C tablist/tabpanel with live countExpr badges and preserves onEnter + validation on tab switch', async () => {
    const loadSpy = vi.fn(() => ({ jde__status: 'SUCCESS' }))
    const { client } = createFakeOrchestrationClient(() => loadSpy())
    const e1: EnterpriseOne = { user: { userId: 'OP1', environment: 'JDV920' }, client }
    const spec = makeTabsSpec()

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        enterpriseOne={e1}
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
      />,
    )
    root.flush()
    await new Promise((r) => setTimeout(r, 15))
    expect(loadSpy).toHaveBeenCalledTimes(1)

    // W3C ARIA tablist + tabpanel + live counts
    const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    expect(tabs).toHaveLength(2)
    expect(tabs[0]!.textContent).toContain('Open Lines')
    expect(tabs[0]!.textContent).toContain('2')
    expect(tabs[1]!.textContent).toContain('Staged')
    expect(tabs[1]!.textContent).toContain('1')
    expect(host.querySelector('[role="tabpanel"]')?.textContent).toContain('Scan Open')

    // Switch tab to Staged -> must NOT re-fire card onEnter!
    tabs[1]!.click()
    root.flush()
    await new Promise((r) => setTimeout(r, 15))
    expect(loadSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[role="tabpanel"]')?.textContent).toContain('Scan Staged')

    // Also verify StackSession.setActiveTab does NOT clear fieldErrors or notice
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    const tabsBlock = spec.cards[0]!.blocks[0]!
    if (tabsBlock.kind === 'tabs') {
      const openForm = tabsBlock.tabs[0]!.blocks[0]!
      if (openForm.kind === 'form') {
        session.runFormActions(openForm.fields, [
          { type: 'callOrchestration', binding: 'loadOpen', inputs: {} },
        ])
        expect(Object.keys(session.snapshot.fieldErrors)).toEqual(['openScan'])
        session.setActiveTab('doc-tabs', 'staged')
        expect(Object.keys(session.snapshot.fieldErrors)).toEqual(['openScan'])
      }
    }
    root.dispose()
  })
})
