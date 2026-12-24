import { css, on, ref, type Handle } from 'remix/component'
import * as UI from '@tamesystems/rondo-ui'
import * as IR from './graph-ir.ts'

export const INSERT_PALETTE_GROUPS = [
  'Work with JD Edwards',
  'Call something else',
  'Decide and repeat',
  'Check and translate values',
  'Tell people',
] as const
export type InsertPaletteGroup = (typeof INSERT_PALETTE_GROUPS)[number]
export interface InsertPaletteProps {
  readonly id: string
  readonly inline?: boolean | undefined
  readonly onSelect: (stepKind: IR.OrchestrationStepType, whileLoop: boolean) => void
  readonly onClose: () => void
}

type Effect = 'Writes' | 'May write' | 'Reads' | 'Runs a UBE' | 'Calls out'
const EFFECTS: Partial<Record<IR.OrchestrationStepType, Effect>> = {
  FormRequest: 'Writes',
  DataRequest: 'Reads',
  Report: 'Runs a UBE',
  Attachment: 'Writes',
  Watchlist: 'Reads',
  Connector: 'Calls out',
  Orchestration: 'May write',
  Custom: 'May write',
  LogicExtension: 'May write',
  CrossReference: 'Reads',
  WhiteList: 'Reads',
  Message: 'Writes',
  Notification: 'Writes',
}
const SPECS = [
  '0|Form request|Open an application form and read or enter values|FormRequest|layout|SREQ FORM_REQUEST',
  '0|Data request|Read rows from a table or business view|DataRequest|database|SREQ DATA_REQUEST',
  '0|Report|Run a report or fetch its output|Report|printer|SREQ UBE REPORT',
  '0|Attachments|Read or change attachments and stored files|Attachment|file|SREQ ATTACHMENTS BLOB',
  "0|Watchlist|Read a watchlist's count and thresholds|Watchlist|activity|SREQ WATCHLISTS",
  '1|Connector|Call another orchestration, a REST service, a database or a file server|Connector|link|SREQ CONNECTOR REST',
  '1|Orchestration|Run another orchestration on this server|Orchestration|flow|ORCH',
  '1|Custom request|Run a script or a business function|Custom|code|SREQ BSFN Groovy CUSTOM',
  '1|Logic extension|Run reusable logic|LogicExtension|alignLeft|LEX',
  '2|Rule|Branch into True and False paths|Rule|sliders|condition branch',
  '2|While loop|Repeat steps while a rule is true|Rule|rotate|loop repeat|1',
  '2|Pause|Stop here until the orchestration is resumed|Pause|clock|stateful wait',
  '3|Cross reference|Translate a value between JD Edwards and another system|CrossReference|columns|XREF',
  '3|White list|Stop unless a value is on an approved list|WhiteList|list|WLST',
  '4|Message|Send an email or a work center message|Message|mail|SREQ MESSAGE email',
  '4|Notification|Send a notification to its subscribers|Notification|send|NTF',
] as const

export const INSERT_PALETTE_ENTRIES = SPECS.map((row) => {
  const [g = '0', label = '', description = '', k = 'Rule', ic = 'list', kw = '', wl = ''] =
    row.split('|')
  const stepKind = k as IR.OrchestrationStepType
  const native = IR.toNativeStepDiscriminator(stepKind)
  const search =
    `${label} ${description} ${native.type} ${native.subType ?? ''} ${kw}`.toLowerCase()
  return {
    id: label.toLowerCase().replaceAll(' ', '-'),
    group: INSERT_PALETTE_GROUPS[Number(g)] as InsertPaletteGroup,
    label,
    description,
    stepKind,
    icon: ic as UI.IconName,
    keywords: kw.split(' '),
    native,
    whileLoop: wl === '1',
    search,
  }
})
export type InsertPaletteEntry = (typeof INSERT_PALETTE_ENTRIES)[number]

const { color: C, density: D, elevation: E, Icon, TextInput, typeScale: T, zIndex: Z } = UI
/** A step that changes data, or may, carries a warning badge. A read stays a quiet pill. */
function renderEffect(effect: Effect | undefined) {
  if (effect === 'Writes' || effect === 'May write') {
    return <UI.StatusBadge tone="warning" icon="alert" label={effect} />
  }
  return effect ? <span mix={effectCss}>{effect}</span> : null
}
const renderOption = (e: InsertPaletteEntry) => (
  <span mix={rowCss}>
    <span mix={[ic1, ic2]}>
      <Icon name={e.icon} size={15} color={C.brand} />
    </span>
    <span mix={txtCss}>
      <span mix={labelRowCss}>
        <span mix={lblCss}>{e.label}</span>
        {renderEffect(EFFECTS[e.stepKind])}
      </span>
      <span mix={[descCss, twoLinesCss]}>{e.description}</span>
    </span>
  </span>
)

const PALETTE_MAX_HEIGHT = 360
const ANCHOR_GAP = 4

function clippingAncestors(anchor: HTMLElement): HTMLElement[] {
  const clips: HTMLElement[] = []
  for (let parent = anchor.parentElement; parent; parent = parent.parentElement) {
    if (['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(parent).overflowY)) {
      clips.push(parent)
    }
  }
  return clips
}

function measurePalette(anchor: HTMLElement, clips: readonly HTMLElement[]) {
  const rect = anchor.getBoundingClientRect()
  let top = 0
  let bottom = document.documentElement.clientHeight || window.innerHeight
  for (const parent of clips) {
    const clipTop = parent.getBoundingClientRect().top + parent.clientTop
    top = Math.max(top, clipTop)
    bottom = Math.min(bottom, clipTop + parent.clientHeight)
  }
  const below = Math.floor(bottom - rect.bottom - ANCHOR_GAP)
  const above = Math.floor(rect.top - top - ANCHOR_GAP)
  return {
    flipAbove: below < PALETTE_MAX_HEIGHT && above > below,
    maxHeight: Math.max(0, Math.min(PALETTE_MAX_HEIGHT, Math.max(above, below))),
  }
}

/** Grouped, searchable 16-entry step insert palette (§5.1). */
export function InsertPalette(handle: Handle<InsertPaletteProps>) {
  const ctrl = UI.createListboxController(`insert-palette-${handle.props.id}`)
  let query = ''
  let focused = false
  let placement = { flipAbove: false, maxHeight: PALETTE_MAX_HEIGHT }
  const onRender = () => UI.requestRender(handle)
  const attach = ref((palette: HTMLElement, signal) => {
    const anchor = palette.parentElement
    if (!anchor) {
      return
    }
    const clips = clippingAncestors(anchor)
    const measure = () => {
      const next = measurePalette(anchor, clips)
      if (next.flipAbove !== placement.flipAbove || next.maxHeight !== placement.maxHeight) {
        placement = next
        onRender()
      }
    }
    for (const el of [anchor, ...clips]) {
      UI.observeResize(el, signal, measure)
    }
    window.addEventListener('resize', measure, { signal })
    window.addEventListener(
      'scroll',
      (event) => {
        if (event.target instanceof Node && event.target.contains(anchor)) {
          measure()
        }
      },
      { capture: true, signal },
    )
    measure()
  })
  return () => {
    const { inline = false, onSelect, onClose } = handle.props
    const q = query.trim().toLowerCase()
    const groups = INSERT_PALETTE_GROUPS.map((label, i) => ({
      id: `grp-${i}`,
      label,
      items: INSERT_PALETTE_ENTRIES.filter(
        (e) => e.group === label && (!q || e.search.includes(q)),
      ),
    })).filter((g) => g.items.length > 0)
    const items = groups.flatMap((g) => g.items)
    const choose = (e: InsertPaletteEntry) => {
      const n = IR.toNativeStepDiscriminator(e.stepKind)
      onSelect(IR.fromNativeStepDiscriminator(n.type, n.subType), e.whileLoop)
    }
    const pos = inline ? [inl] : [ctr, placement.flipAbove ? above : below]
    const stop = on<HTMLDivElement, 'click'>('click', (e) => e.stopPropagation())
    const lb = UI.renderAccessibleListbox({
      controller: ctrl,
      ariaLabel: 'Step types',
      groups,
      getKey: (e) => e.id,
      onSelect: choose,
      onRender,
      maxHeight: '304px',
      groupHeadingMix: grpHeadCss,
      optionMix: optCss,
      activeOptionMix: actCss,
      renderOption,
    })
    return (
      <div
        data-insert-palette="true"
        style={{ maxHeight: `${inline ? PALETTE_MAX_HEIGHT : placement.maxHeight}px` }}
        mix={[sh1, sh2, sh3, ...pos, inline ? undefined : attach, stop]}
      >
        <TextInput
          type="search"
          size="sm"
          leadingIcon="search"
          ariaLabel="Find a step type"
          placeholder="Find a step type"
          value={query}
          {...ctrl.comboboxProps(true, items.length)}
          onInputRef={(el) => !focused && ((focused = true), el.focus({ preventScroll: !inline }))}
          onChange={(next) => ((query = next), ctrl.reset(), onRender())}
          onKeyDown={(ev) =>
            ctrl.handleKeyDown(ev, {
              open: true,
              items,
              onSelect: choose,
              onEscape: onClose,
              onRender,
            })
          }
        />
        {items.length ? lb : <div mix={descCss}>{`No step types match “${query.trim()}”`}</div>}
      </div>
    )
  }
}

const sh1 = css({
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  padding: '8px',
  '& > :first-child': { flexShrink: 0 },
})
const sh2 = css({ borderRadius: D.radiusCard, zIndex: Z.popover })
const sh3 = css({ border: `1px solid ${C.borderStrong}`, background: C.surface, boxShadow: E.md })
const ctr = css({ position: 'absolute', left: '50%', transform: 'translateX(-50%)' })
const below = css({ top: '100%', width: '320px', marginTop: `${ANCHOR_GAP}px` })
const above = css({ bottom: '100%', width: '320px', marginBottom: `${ANCHOR_GAP}px` })
const inl = css({ position: 'relative', width: '100%' })
const grpHeadCss = css({
  fontSize: T.xs,
  fontWeight: 600,
  textTransform: 'none',
  letterSpacing: 'normal',
})
const optCss = css({ padding: '4px 8px', border: 'none', background: 'transparent' })
const actCss = css({ background: C.brandTint })
const rowCss = css({ display: 'flex', alignItems: 'center', gap: '8px', minHeight: '32px' })
const ic1 = css({ display: 'grid', placeItems: 'center', flexShrink: 0, width: '24px' })
const ic2 = css({ height: '24px', borderRadius: D.radiusPill, background: C.brandTint })
const txtCss = css({ display: 'grid', gap: '1px', minWidth: 0 })
const lblCss = css({ fontSize: T.sm, fontWeight: 600, color: C.text })
const descCss = css({ fontSize: T.xs, color: C.textSecondary })
const labelRowCss = css({ display: 'flex', alignItems: 'center', gap: '8px' })
const effectCss = css({
  paddingInline: '6px',
  borderRadius: D.radiusPill,
  background: C.surfaceSubtle,
  color: C.textSecondary,
  fontSize: T.xxs,
})
const twoLinesCss = css({
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  overflow: 'hidden',
  overflowWrap: 'anywhere',
})
