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
const renderOption = (e: InsertPaletteEntry) => (
  <span mix={rowCss}>
    <span mix={[ic1, ic2]}>
      <Icon name={e.icon} size={15} color={C.brand} />
    </span>
    <span mix={txtCss}>
      <span mix={lblCss}>{e.label}</span>
      <span mix={[descCss, ellCss]}>{e.description}</span>
    </span>
  </span>
)

/** Grouped, searchable 16-entry step insert palette (§5.1). */
export function InsertPalette(handle: Handle<InsertPaletteProps>) {
  const ctrl = UI.createListboxController(`insert-palette-${handle.props.id}`)
  let [query, focused, flipAbove] = ['', false, false]
  const onRender = () => UI.requestRender(handle)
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
    const pos = inline ? [inl] : [ctr, flipAbove ? above : below]
    const onBox = (el: HTMLElement) => {
      const b = el.parentElement?.getBoundingClientRect().bottom ?? 0
      if (b > 0 && window.innerHeight > 0 && window.innerHeight - b < 360 !== flipAbove) {
        flipAbove = !flipAbove
        onRender()
      }
    }
    const stop = on<HTMLDivElement, 'click'>('click', (e) => e.stopPropagation())
    const lb = UI.renderAccessibleListbox({
      controller: ctrl,
      ariaLabel: 'Step types',
      groups,
      getKey: (e) => e.id,
      onSelect: choose,
      onRender,
      maxHeight: '304px',
      listMix: listCss,
      optionMix: optCss,
      activeOptionMix: actCss,
      renderOption,
    })
    return (
      <div data-insert-palette="true" mix={[sh1, sh2, sh3, ...pos, ref(onBox), stop]}>
        <TextInput
          type="search"
          size="sm"
          leadingIcon="search"
          ariaLabel="Find a step type"
          placeholder="Find a step type"
          value={query}
          autoFocus
          {...ctrl.comboboxProps(true, items.length)}
          onInputRef={(el) => !focused && ((focused = true), el.focus())}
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

const sh1 = css({ boxSizing: 'border-box', display: 'grid', gap: '4px', padding: '8px' })
const sh2 = css({ maxHeight: '360px', borderRadius: D.radiusCard, zIndex: Z.popover })
const sh3 = css({ border: `1px solid ${C.borderStrong}`, background: C.surface, boxShadow: E.md })
const ctr = css({ position: 'absolute', left: '50%', transform: 'translateX(-50%)' })
const below = css({ top: '100%', width: '320px', marginTop: '4px' })
const above = css({ bottom: '100%', width: '320px', marginBottom: '4px' })
const inl = css({ position: 'relative', width: '100%' })
const gh = '& [role="group"] > div:first-child'
const listCss = css({ [gh]: { fontSize: T.xs, fontWeight: 600, textTransform: 'none' } })
const optCss = css({ padding: '4px 8px', border: 'none', background: 'transparent' })
const actCss = css({ background: C.brandTint })
const rowCss = css({ display: 'flex', alignItems: 'center', gap: '8px', minHeight: '32px' })
const ic1 = css({ display: 'grid', placeItems: 'center', flexShrink: 0, width: '24px' })
const ic2 = css({ height: '24px', borderRadius: D.radiusPill, background: C.brandTint })
const txtCss = css({ display: 'grid', gap: '1px', minWidth: 0 })
const lblCss = css({ fontSize: T.sm, fontWeight: 600, color: C.text })
const descCss = css({ fontSize: T.xs, color: C.textSecondary })
const ellCss = css({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' })
