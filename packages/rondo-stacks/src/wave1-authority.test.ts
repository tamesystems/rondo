import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'

import { loadBlockCases } from './block-cases.test-support.ts'
import {
  analyzeStackDataFlow,
  BLOCK_CHILD_SLOTS,
  blockContainsDescendantId,
  buildStackCatalogPrompt,
  classifyTemplateToken,
  collectBlocksInTree,
  collectReferencedTagsInExpr,
  compileStackIR,
  evaluateExpr,
  evaluateText,
  extractBindingExprRefs,
  extractTemplateRefs,
  filterBlockTree,
  findBlockInTree,
  findBlockPathInTree,
  mapBlockTree,
  parseStackSpec,
  STACK_BLOCK_DESCRIPTORS,
  STACK_BLOCK_KINDS,
  walkBlockTree,
  type EvalContext,
  type StackBlock,
  type StackSpec,
} from './core.ts'

function readSchemaBlockKinds(): string[] {
  const raw = readFileSync(
    resolve(process.cwd(), 'packages/rondo-stacks/schema/stackspec.schema.json'),
    'utf8',
  )
  const parsed = JSON.parse(raw) as {
    $defs?: {
      StackCard?: {
        properties?: {
          blocks?: { items?: { properties?: { kind?: { enum?: string[] } } } }
        }
      }
    }
  }
  return parsed.$defs?.StackCard?.properties?.blocks?.items?.properties?.kind?.enum ?? []
}

function makeNestedBlocks(): StackBlock[] {
  return [
    {
      kind: 'section',
      id: 'sec_outer',
      title: 'Outer',
      visible: { op: 'eq', left: { $state: 'showOuter' }, right: true },
      blocks: [
        {
          kind: 'split',
          id: 'split_mid',
          left: [
            { kind: 'banner', id: 'ban_left', tone: 'info', message: 'Left' },
            {
              kind: 'section',
              id: 'sec_inner',
              title: 'Inner',
              blocks: [{ kind: 'banner', id: 'ban_deep', tone: 'warning', message: 'Deep' }],
            },
          ],
          right: [{ kind: 'rawResponse', id: 'raw_right', label: 'Raw', valuePath: 'reply' }],
        },
      ],
    },
    { kind: 'banner', id: 'ban_tail', tone: 'success', message: 'Tail' },
  ]
}

describe('Wave 1 single block-descriptor and tree authority', () => {
  it('keeps STACK_BLOCK_DESCRIPTORS, BLOCK_CHILD_SLOTS, JSON Schema, prompt, and parser in exact agreement', () => {
    const descriptorKinds = [...STACK_BLOCK_KINDS].toSorted((a, b) => a.localeCompare(b))
    const slotKinds = Object.keys(BLOCK_CHILD_SLOTS).toSorted((a, b) => a.localeCompare(b))
    const schemaKinds = [...readSchemaBlockKinds()].toSorted((a, b) => a.localeCompare(b))
    const caseKinds = [...new Set(loadBlockCases().map((entry) => entry.kind))].toSorted((a, b) =>
      a.localeCompare(b),
    )

    expect(descriptorKinds).toEqual(slotKinds)
    expect(descriptorKinds).toEqual(schemaKinds)
    expect(descriptorKinds).toEqual(caseKinds)

    const prompt = buildStackCatalogPrompt()
    for (const kind of STACK_BLOCK_KINDS) {
      expect(prompt).toContain(`- ${STACK_BLOCK_DESCRIPTORS[kind].promptSpec}`)
    }

    // Verify parseStackSpec rejects any unknown block kind while accepting valid kinds.
    const invalid = parseStackSpec({
      version: 1,
      meta: { id: 'test-unknown', title: 'Unknown Block' },
      orchestrations: {},
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [{ kind: 'mystery', id: 'm1' }] }],
    })
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) {
      expect(invalid.errors.join(' ')).toMatch(/kind/i)
    }
  })

  it('walks in deterministic pre-order and supports visibility pruning via return false', () => {
    const tree = makeNestedBlocks()
    const fullOrder: string[] = []
    walkBlockTree(tree, (b) => {
      fullOrder.push(b.id)
    })
    expect(fullOrder).toEqual([
      'sec_outer',
      'split_mid',
      'ban_left',
      'sec_inner',
      'ban_deep',
      'raw_right',
      'ban_tail',
    ])

    const prunedOrder: string[] = []
    walkBlockTree(tree, (b) => {
      prunedOrder.push(b.id)
      if (b.id === 'sec_outer') {
        return false
      }
      return true
    })
    expect(prunedOrder).toEqual(['sec_outer', 'ban_tail'])
  })

  it('maps, filters, finds, resolves paths, and detects descendants across nested sections and splits', () => {
    const tree = makeNestedBlocks()

    expect(findBlockInTree(tree, 'ban_deep')?.kind).toBe('banner')
    expect(findBlockInTree(tree, 'missing')).toBeUndefined()
    expect(findBlockPathInTree(tree, 'ban_deep')?.map((b) => b.id)).toEqual([
      'sec_outer',
      'split_mid',
      'sec_inner',
      'ban_deep',
    ])

    const split = findBlockInTree(tree, 'split_mid')!
    expect(blockContainsDescendantId(split, 'sec_inner')).toBe(true)
    expect(blockContainsDescendantId(split, 'ban_deep')).toBe(true)
    expect(blockContainsDescendantId(split, 'ban_tail')).toBe(false)

    const mapped = mapBlockTree(tree, (b) =>
      b.kind === 'banner' && typeof b.message === 'string' ? { ...b, message: `${b.message}!` } : b,
    )
    const mappedDeep = findBlockInTree(mapped, 'ban_deep')
    expect(mappedDeep?.kind === 'banner' ? mappedDeep.message : '').toBe('Deep!')

    const filtered = filterBlockTree(tree, (b) => b.id !== 'sec_inner')
    expect(findBlockInTree(filtered, 'sec_inner')).toBeUndefined()
    expect(findBlockInTree(filtered, 'ban_deep')).toBeUndefined()
    expect(findBlockInTree(filtered, 'raw_right')).toBeDefined()

    const banners = collectBlocksInTree(
      tree,
      (b): b is Extract<StackBlock, { kind: 'banner' }> => b.kind === 'banner',
    )
    expect(banners.map((b) => b.id)).toEqual(['ban_left', 'ban_deep', 'ban_tail'])
  })
})

describe('Wave 1 shared binding-reference tokenizer parity', () => {
  it('classifies every runtime builtin prefix identically across eval, data-flow, IR, and ignition tags', () => {
    const template =
      '{{today}}|{{today.julian}}|{{state.order.no}}|{{bareKey}}|{{item.LITM}}|{{user.userId}}|{{response.status}}|{{step.create.doco}}|{{tag.line1Speed}}|{{tagQuality.line1Speed}}'

    const refs = extractTemplateRefs(template)
    expect(refs).toEqual([
      { kind: 'today', julian: false },
      { kind: 'today', julian: true },
      { kind: 'state', path: 'order.no', rootKey: 'order' },
      { kind: 'state', path: 'bareKey', rootKey: 'bareKey' },
      { kind: 'item', path: 'LITM' },
      { kind: 'user', path: 'userId' },
      { kind: 'response', path: 'status' },
      { kind: 'step', path: 'create.doco' },
      { kind: 'tag', key: 'line1Speed' },
      { kind: 'tagQuality', key: 'line1Speed' },
    ])

    const ctx: EvalContext = {
      now: new Date(Date.UTC(2026, 0, 15, 12, 0, 0)),
      state: { order: { no: '1042' }, bareKey: 'VAL' },
      item: { LITM: '220' },
      user: { userId: 'JDE', environment: 'JDV920', userName: 'JDE' },
      lastResponse: { status: 'OK' },
      steps: { create: { doco: '9001' } },
      tags: { line1Speed: { value: 42, quality: 'good' } },
    }
    expect(evaluateText({ $template: template }, ctx)).toBe(
      '2026-01-15|126015|1042|VAL|220|JDE|OK|9001|42|good',
    )

    const condExpr = {
      $cond: { op: 'eq' as const, left: { $state: 'flag' }, right: true },
      whenTrue: { $step: 'create.doco' },
      whenFalse: { $tag: 'line1Speed' },
    }
    expect(evaluateExpr(condExpr, { ...ctx, state: { flag: true } })).toBe('9001')
    expect(evaluateExpr(condExpr, { ...ctx, state: { flag: false } })).toBe(42)
    expect(extractBindingExprRefs(condExpr)).toEqual([
      { kind: 'state', path: 'flag', rootKey: 'flag' },
      { kind: 'step', path: 'create.doco' },
      { kind: 'tag', key: 'line1Speed' },
    ])

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wave1-token-parity', title: 'Token Parity' },
      orchestrations: {},
      initialState: { order: { no: '1042' }, bareKey: 'VAL' },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'banner',
              id: 'b1',
              tone: 'info',
              message: { $template: template },
            },
          ],
        },
      ],
    }

    // Data-flow must record ONLY `order` and `bareKey` as state reads (never `step`, `today`, `tag`, etc.).
    const flow = analyzeStackDataFlow(spec)
    expect(flow.byStateKey.order?.readers.length).toBeGreaterThan(0)
    expect(flow.byStateKey.bareKey?.readers.length).toBeGreaterThan(0)
    for (const builtin of ['today', 'item', 'user', 'response', 'step', 'tag', 'tagQuality']) {
      expect(flow.byStateKey[builtin]).toBeUndefined()
    }

    // IR compiler must record tag read + quality refs from the shared template tokenizer.
    const ir = compileStackIR(spec)
    expect(ir.tagRefs.map((r) => `${r.kind}:${r.tagKey}`)).toEqual([
      'read:line1Speed',
      'quality:line1Speed',
    ])

    // Ignition tag collector must detect the tag key referenced in `{{tag.*}}` and `{{tagQuality.*}}`.
    const tagSet = new Set<string>()
    collectReferencedTagsInExpr({ $template: template }, tagSet)
    expect([...tagSet]).toEqual(['line1Speed'])

    // Direct classifier spot-checks
    expect(classifyTemplateToken('step.post.orderNo')).toEqual({
      kind: 'step',
      path: 'post.orderNo',
    })
  })
})
