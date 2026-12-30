import { css, on, type RemixNode } from 'remix/component'

import {
  card,
  color,
  Icon,
  Section,
  SegmentedControl,
  segmentedPanelId,
  segmentedTabId,
} from '@tamesystems/rondo-ui'

import { resolveTabsBlockViewModel } from './block-viewmodels.ts'

import {
  factsCard,
  factsTitle,
  splitEqual,
  splitGrid,
  splitRightPane,
  splitWideLeft,
  splitWideRight,
  stackGap,
} from './blocks/block-styles.ts'
import { isVisible, type BlockCallbacks } from './blocks/block-types.ts'
import { decorateBlockForCanvas, renderEmptyContainerPrompt } from './blocks/canvas-decorator.tsx'
import {
  renderBannerBlock,
  renderChartBlock,
  renderFactsBlock,
  renderMetricsBlock,
  renderProgressBlock,
  renderRawResponseBlock,
} from './blocks/DataBlocks.tsx'
import { renderFormBlock } from './blocks/FormBlock.tsx'
import { renderTableBlock } from './blocks/TableBlock.tsx'
import {
  renderActionsBlock,
  renderAttachmentsBlock,
  renderDecisionBarBlock,
  renderFileUploadBlock,
} from './blocks/WorkflowBlocks.tsx'
import { readPath, type EvalContext } from './eval.ts'
import type { StackBlock } from './spec.ts'

export type {
  BlockCallbacks,
  CanvasInlineRenameTarget,
  StackCanvasEditor,
} from './blocks/block-types.ts'

function renderContainerBlocks(options: {
  readonly blocks: readonly StackBlock[]
  readonly ctx: EvalContext
  readonly callbacks: BlockCallbacks
  readonly emptyPrompt: string
  readonly emptyButtonLabel: string
  readonly parentBlockId: string
  readonly pane?: 'left' | 'right' | undefined
  readonly targetLabel: string
}): RemixNode {
  if (options.blocks.length > 0) {
    return options.blocks.map((child) => renderStackBlock(child, options.ctx, options.callbacks))
  }
  const onQuickAddBlock = options.callbacks.editor?.onQuickAddBlock
  if (!onQuickAddBlock) {
    return null
  }
  return renderEmptyContainerPrompt({
    prompt: options.emptyPrompt,
    buttonLabel: options.emptyButtonLabel,
    onAdd: () =>
      onQuickAddBlock(
        options.callbacks.cardId,
        options.parentBlockId,
        options.pane,
        options.targetLabel,
      ),
  })
}

function renderSplitBlock(
  block: Extract<StackBlock, { kind: 'split' }>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  let ratioStyle = splitEqual
  if (block.ratio === 'wideLeft') {
    ratioStyle = splitWideLeft
  } else if (block.ratio === 'wideRight') {
    ratioStyle = splitWideRight
  }
  return (
    <div key={block.id} mix={[splitGrid, ratioStyle]}>
      <div mix={stackGap}>
        {renderContainerBlocks({
          blocks: block.left,
          ctx,
          callbacks,
          emptyPrompt: 'Left pane has no blocks yet.',
          emptyButtonLabel: '+ Add to left pane',
          parentBlockId: block.id,
          pane: 'left',
          targetLabel: 'Left pane',
        })}
      </div>
      <div mix={[stackGap, splitRightPane]}>
        {renderContainerBlocks({
          blocks: block.right,
          ctx,
          callbacks,
          emptyPrompt: 'Right pane has no blocks yet.',
          emptyButtonLabel: '+ Add to right pane',
          parentBlockId: block.id,
          pane: 'right',
          targetLabel: 'Right pane',
        })}
      </div>
    </div>
  )
}

function renderSectionBlock(
  b: Extract<StackBlock, { kind: 'section' }>,
  ctx: EvalContext,
  cb: BlockCallbacks,
): RemixNode {
  const children = (
    <div mix={stackGap}>
      {renderContainerBlocks({
        blocks: b.blocks,
        ctx,
        callbacks: cb,
        emptyPrompt: 'This section has no blocks yet. Add a block or drag one in.',
        emptyButtonLabel: '+ Add block to section',
        parentBlockId: b.id,
        targetLabel: b.title || 'section',
      })}
    </div>
  )
  if (b.collapsible === true && cb.editor === undefined) {
    const stateKey = `__sec_open_${b.id}`
    const stored = readPath(ctx.state, stateKey)
    const isOpen = typeof stored === 'boolean' ? stored : b.defaultCollapsed !== true
    return (
      <section key={b.id} mix={[card, factsCard]}>
        <button
          type="button"
          aria-expanded={isOpen}
          mix={[collapsibleSectionBtn, on('click', () => cb.onSetState(stateKey, !isOpen))]}
        >
          <Icon
            name={isOpen ? 'chevronDown' : 'chevronRight'}
            size={14}
            color={color.textSecondary}
          />
          <span mix={factsTitle}>{b.title}</span>
        </button>
        {isOpen ? children : null}
      </section>
    )
  }
  return (
    <Section key={b.id} step={b.step} title={b.title} state="current" description={b.description}>
      {children}
    </Section>
  )
}

const collapsibleSectionBtn = css({
  appearance: 'none',
  margin: 0,
  padding: 0,
  border: 'none',
  background: 'transparent',
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  width: '100%',
  textAlign: 'left',
  cursor: 'pointer',
  color: color.text,
  '&:focus-visible': {
    outline: `2px solid ${color.focus}`,
    outlineOffset: '2px',
    borderRadius: '4px',
  },
})

function renderTabsBlock(
  b: Extract<StackBlock, { kind: 'tabs' }>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const vm = resolveTabsBlockViewModel(b, ctx, callbacks.activeTabs?.[b.id])
  const idPrefix = `stack-tabs-${b.id}`
  return (
    <div key={b.id} mix={stackGap} data-tabs-block={b.id}>
      <SegmentedControl
        ariaLabel="Section views"
        idPrefix={idPrefix}
        role="tablist"
        value={vm.activeKey}
        options={vm.options.map((opt) => ({
          value: opt.key,
          label: opt.label,
          badge: opt.count,
          panelId: segmentedPanelId(idPrefix, opt.key),
        }))}
        onChange={(nextKey) => {
          callbacks.onSelectTab?.(b.id, nextKey)
          if (b.stateKey !== undefined && b.stateKey.trim() !== '') {
            callbacks.onSetState(b.stateKey, nextKey)
          }
        }}
      />
      {vm.activePane !== undefined ? (
        <div
          id={segmentedPanelId(idPrefix, vm.activePane.key)}
          role="tabpanel"
          aria-labelledby={segmentedTabId(idPrefix, vm.activePane.key)}
          mix={stackGap}
        >
          {renderContainerBlocks({
            blocks: vm.activePane.blocks,
            ctx,
            callbacks,
            emptyPrompt: `Empty "${vm.activePane.label}" tab — add blocks to populate this pane.`,
            emptyButtonLabel: `Add block to ${vm.activePane.label}`,
            parentBlockId: b.id,
            targetLabel: `Tab "${vm.activePane.label}"`,
          })}
        </div>
      ) : null}
    </div>
  )
}

const BLOCK_RENDERERS: {
  readonly [K in StackBlock['kind']]: (
    block: Extract<StackBlock, { kind: K }>,
    ctx: EvalContext,
    callbacks: BlockCallbacks,
  ) => RemixNode
} = {
  banner: (b, ctx) => renderBannerBlock(b, ctx),
  progress: renderProgressBlock,
  section: (b, ctx, cb) => renderSectionBlock(b, ctx, cb),
  split: (b, ctx, cb) => renderSplitBlock(b, ctx, cb),
  tabs: (b, ctx, cb) => renderTabsBlock(b, ctx, cb),
  form: (b, ctx, cb) => renderFormBlock(b, ctx, cb),
  facts: (b, ctx, cb) => renderFactsBlock(b, ctx, cb.editor !== undefined),
  metrics: (b, ctx, cb) => renderMetricsBlock(b, ctx, cb),
  table: (b, ctx, cb) => renderTableBlock(b, ctx, cb),
  actions: (b, ctx, cb) => renderActionsBlock(b, ctx, cb),
  rawResponse: (b, ctx) => renderRawResponseBlock(b, ctx),
  fileUpload: (b, ctx, cb) => renderFileUploadBlock(b, ctx, cb),
  chart: (b, ctx, cb) => renderChartBlock(b, ctx, cb),
  attachments: (b, ctx, cb) => renderAttachmentsBlock(b, ctx, cb),
  decisionBar: (b, ctx, cb) => renderDecisionBarBlock(b, ctx, cb),
}

function renderBlockInner(
  block: StackBlock,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const renderer = BLOCK_RENDERERS[block.kind] as (
    b: StackBlock,
    c: EvalContext,
    cb: BlockCallbacks,
  ) => RemixNode
  return renderer(block, ctx, callbacks)
}

export function renderStackBlock(
  block: StackBlock,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const visible = isVisible(block, ctx)
  if (!visible && callbacks.editor === undefined) {
    return null
  }
  const inner = renderBlockInner(block, ctx, callbacks)
  return decorateBlockForCanvas({ block, visible, inner, callbacks })
}
