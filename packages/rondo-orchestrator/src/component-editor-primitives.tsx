import { css, type RemixNode } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import type { KeptAsSavedEntry } from './graph-ir.ts'
import { KeptAsSavedSection } from './KeptAsSavedSection.tsx'

export { renderInspectorSection, renderRowList, summaryText } from './inspector-primitives.tsx'
export type { InspectorFact } from './inspector-primitives.tsx'
export { renderScriptRuntimeNotice, type ScriptRuntimeAvailability } from './end-extra-sections.tsx'

const { Banner, Button, color: C, ModalDialog, SegmentedControl, SelectField, typeScale: T } = UI
const vis = (n: RemixNode) => n !== null && n !== undefined && n !== false && n !== ''
const band = (k: string, body: RemixNode, mix = bandCss) =>
  vis(body) ? (
    <div data-editor-band={k} mix={mix}>
      {body}
    </div>
  ) : null
const pane = (el: RemixNode, mix: typeof masterCss, label?: string) => (
  <div aria-label={label} mix={mix}>
    {el}
  </div>
)
const modalBtn = (v: UI.ButtonVariant, text: string, onPress: () => void) => (
  <Button variant={v} size="sm" onPress={onPress}>
    {text}
  </Button>
)

export interface ComponentEditorSurfaceProps {
  readonly notices?: readonly RemixNode[] | undefined
  readonly target?: RemixNode | undefined
  readonly modeBar?: RemixNode | undefined
  readonly work: RemixNode
  readonly moreOptions?: RemixNode | undefined
  readonly keptEntries?: readonly KeptAsSavedEntry[] | undefined
  readonly modal?: RemixNode | undefined
}
export type EditorTargetBandProps = {
  readonly children: RemixNode
  readonly ariaLabel?: string | undefined
}
export type EditorModeOption<T extends string> = UI.SegmentedOption<T> & {
  readonly hint?: string | undefined
}
export interface EditorModeBarProps<T extends string> extends Pick<
  UI.SegmentedControlProps<T>,
  'ariaLabel' | 'role' | 'idPrefix' | 'fullWidth'
> {
  readonly id?: string | undefined
  readonly activeValue: T
  readonly options: readonly EditorModeOption<T>[]
  readonly onChange: (next: T) => void
  readonly compactSelect?: boolean | undefined
  readonly trailing?: RemixNode | undefined
}
export interface ModeSwitchConfirmModalProps {
  readonly open: boolean
  readonly currentLabel: string
  readonly nextLabel: string
  readonly discardSummary: string
  readonly onConfirm: () => void
  readonly onCancel: () => void
}
export interface EditorMasterDetailProps {
  readonly master: RemixNode
  readonly detail: RemixNode
  readonly masterLabel?: string | undefined
  readonly detailLabel?: string | undefined
  readonly aside?: RemixNode | undefined
  readonly asideLabel?: string | undefined
  /** The master is a strip across the top: a list of one needs no column of its own. */
  readonly masterAbove?: boolean | undefined
}
export type EditorReadOnlyBannerProps = {
  readonly editable: boolean
  readonly canReserve: boolean | undefined
  readonly onReserve?: (() => void) | undefined
}

const moreNode = (opts: RemixNode, kept: readonly KeptAsSavedEntry[]) =>
  vis(opts) || kept.length > 0
    ? [opts, kept.length > 0 ? <KeptAsSavedSection entries={kept} variant="inspector" /> : null]
    : null

/** Shared 5-band component editor surface (`docs/ORCHESTRATOR_UX_SPEC.md` §6.1). */
export function renderComponentEditorSurface(p: ComponentEditorSurfaceProps): RemixNode {
  const notices = (p.notices ?? []).filter(vis).slice(0, 2)
  return (
    <div data-component-editor-surface="" mix={surfaceCss}>
      {notices.length > 0 ? band('notices', notices, stack8Css) : null}
      {band('target', p.target)}
      {band('mode', p.modeBar)}
      {band('work', p.work)}
      {band('more', moreNode(p.moreOptions, p.keptEntries ?? []), stack8Css)}
      {p.modal}
    </div>
  )
}

/** Band 2 target grid (`repeat(auto-fit, minmax(min(100%, 180px), 1fr))`, 8px gap, no card box). */
export const renderEditorTargetBand = (p: EditorTargetBandProps): RemixNode => (
  <div data-editor-target-band="" aria-label={p.ariaLabel} mix={targetCss}>
    {p.children}
  </div>
)

/** Band 3 mode bar: `SegmentedControl role="group"` (or narrow `SelectField`) plus active hint. */
export function renderEditorModeBar<T extends string>(p: EditorModeBarProps<T>): RemixNode {
  const hint = p.options.find((o) => o.value === p.activeValue)?.hint
  const onPick = (v: string) =>
    p.options.filter((o) => o.value === v).forEach((o) => p.onChange(o.value))
  const control = p.compactSelect ? (
    <SelectField
      id={p.id ?? 'editor-mode-select'}
      label={p.ariaLabel}
      value={p.activeValue}
      hint={hint}
      options={p.options}
      onChange={onPick}
    />
  ) : (
    <>
      <div mix={rowCss}>
        <SegmentedControl {...p} role={p.role ?? 'group'} value={p.activeValue} />
        {p.trailing}
      </div>
      {hint ? <p mix={hintCss}>{hint}</p> : null}
    </>
  )
  return (
    <div data-editor-mode-bar="" mix={stack4Css}>
      {control}
      {p.compactSelect ? p.trailing : null}
    </div>
  )
}

/** Confirmation `ModalDialog` before a destructive mode switch. */
export function renderModeSwitchConfirmModal(p: ModeSwitchConfirmModalProps): RemixNode {
  if (!p.open) {
    return null
  }
  const go = `Switch to ${p.nextLabel}`
  const footer = [
    modalBtn('secondary', `Keep ${p.currentLabel}`, p.onCancel),
    modalBtn('primary', go, p.onConfirm),
  ]
  return (
    <ModalDialog title={`${go}?`} onCancel={p.onCancel} footer={footer}>
      <p mix={copyCss}>{p.discardSummary}</p>
    </ModalDialog>
  )
}

/** Band 4 master/detail split with 1px divider, stacking under 720px and optional 300px 3rd pane. */
export function renderEditorMasterDetail(p: EditorMasterDetailProps): RemixNode {
  const hasAside = vis(p.aside)
  const split = hasAside ? splitThreeCss : splitCss
  return (
    <div data-editor-master-detail="" mix={p.masterAbove ? aboveCss : split}>
      {pane(p.master, p.masterAbove ? aboveMasterCss : masterCss, p.masterLabel)}
      {pane(p.detail, p.masterAbove ? aboveDetailCss : detailCss, p.detailLabel)}
      {hasAside ? pane(p.aside, asideCss, p.asideLabel) : null}
    </div>
  )
}

/** Component-scoped read-only notice for Band 1; returns nothing when editable. */
export function renderEditorReadOnlyBanner(p: EditorReadOnlyBannerProps): RemixNode {
  if (p.editable) {
    return null
  }
  const headline =
    p.canReserve === false
      ? 'You can view this component but not change it'
      : 'Reserve this component to make changes'
  const action =
    p.canReserve === true && p.onReserve ? modalBtn('primary', 'Reserve', p.onReserve) : undefined
  return <Banner tone="info" headline={headline} action={action} />
}

const div = `1px solid ${C.border}`
const [q720, q1100] = ['@container (max-width: 720px)', '@container (min-width: 1100px)'] as const
const grid1 = { gridTemplateColumns: 'minmax(0, 1fr)' } as const
const col = { display: 'grid', ...grid1, minWidth: 0 } as const
const divStart = { borderInlineStart: div, paddingInlineStart: '16px' } as const
const surfaceCss = css({ ...col, containerType: 'inline-size', gap: '16px' })
const stack8Css = css({ ...col, gap: '8px' })
const stack4Css = css({ ...col, gap: '4px' })
const bandCss = css({ minWidth: 0 })
const targetCss = css({
  ...col,
  overflowWrap: 'anywhere',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))',
  alignItems: 'start',
  gap: '8px',
})
const rowCss = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
const hintCss = css({ margin: 0, fontSize: T.xs, color: C.textSecondary })
const copyCss = css({ margin: 0, fontSize: T.sm, color: C.text, lineHeight: 1.45 })
const splitCss = css({
  ...col,
  gridTemplateColumns: 'minmax(240px, 320px) minmax(0, 1fr)',
  alignItems: 'start',
  [q720]: grid1,
})
const splitThreeCss = [
  splitCss,
  css({ [q1100]: { gridTemplateColumns: 'minmax(240px, 320px) minmax(0, 1fr) 300px' } }),
]
const masterCss = css({
  minWidth: 0,
  paddingInlineEnd: '16px',
  [q720]: { paddingInlineEnd: 0, paddingBottom: '16px' },
})
const detailCss = css({
  minWidth: 0,
  ...divStart,
  [q720]: { borderInlineStart: 'none', borderTop: div, paddingInlineStart: 0, paddingTop: '16px' },
})
const aboveCss = css({
  ...col,
  alignItems: 'start',
  rowGap: '16px',
  [q1100]: { gridTemplateColumns: 'minmax(0, 1fr) 300px', columnGap: '16px' },
})
const aboveMasterCss = css({
  gridColumn: '1 / -1',
  minWidth: 0,
  paddingBottom: '8px',
  borderBottom: div,
})
// The strip's rule is the detail's top edge: its first section draws no second one 16px under it.
const aboveDetailCss = css({
  minWidth: 0,
  '& > * > :first-child': { borderTop: 'none !important' },
})
const asideCss = css({ display: 'none', minWidth: 0, [q1100]: { display: 'block', ...divStart } })
