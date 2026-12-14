import { css, type Handle, type RemixNode } from 'remix/component'

import { assertNever } from '@tamesystems/rondo-host'
import type { StackBlock } from '@tamesystems/rondo-stacks'
import { color, elevation, typeScale } from '@tamesystems/rondo-ui'

type BlockKind = StackBlock['kind']
type Styles = Parameters<typeof css>[0]

export interface BlockMiniPreviewProps {
  readonly kind: BlockKind
}

interface MiniState {
  /** How the part looks at rest. Animated properties live here, never inline. */
  readonly rest: Styles
  /** How the part looks while its tile is hovered or focused. */
  readonly hover: Styles
  /** Stagger, in milliseconds, before the part starts moving. */
  readonly delay?: number
}

const EASE = 'cubic-bezier(0.16, 1, 0.3, 1)'
const ANIMATED = ['transform', 'opacity', 'background-color', 'border-color', 'box-shadow']
const TRANSITION = ANIMATED.map((property) => `${property} 0.45s ${EASE}`).join(', ')
const LIFT_SHADOW = elevation.sm
const GROW = { transformOrigin: 'left center' } as const

/** Every animated part of every preview: its rest state and its hover state. */
const MINI = {
  formField: {
    rest: { borderColor: color.borderStrong, boxShadow: '0 0 0 0 transparent' },
    hover: { borderColor: color.brand, boxShadow: `0 0 0 2px ${color.brandTint}` },
  },
  formTyping: {
    rest: { ...GROW, transform: 'scaleX(0)', opacity: 0 },
    hover: { transform: 'scaleX(1)', opacity: 1 },
    delay: 80,
  },
  formCta: {
    rest: { transform: 'translateY(0) scale(1)' },
    hover: { transform: 'translateY(1px) scale(0.94)' },
    delay: 220,
  },
  actionPrimary: {
    rest: { transform: 'translateY(0) scale(1)' },
    hover: { transform: 'translateY(-2px) scale(1.04)' },
  },
  actionSecond: {
    rest: { transform: 'translateY(0)', borderColor: color.borderStrong },
    hover: { transform: 'translateY(-2px)', borderColor: color.brand },
    delay: 70,
  },
  actionThird: {
    rest: { transform: 'translateY(0)', borderColor: color.borderStrong },
    hover: { transform: 'translateY(-2px)', borderColor: color.brand },
    delay: 140,
  },
  uploadZone: {
    rest: { borderColor: color.borderStrong },
    hover: { borderColor: color.brand },
  },
  uploadArrow: {
    rest: { transform: 'translateY(0)' },
    hover: { transform: 'translateY(-3px)' },
  },
  uploadFill: {
    rest: { ...GROW, transform: 'scaleX(0)' },
    hover: { transform: 'scaleX(1)' },
    delay: 90,
  },
  tablePill: {
    rest: { backgroundColor: color.border },
    hover: { backgroundColor: color.brand },
  },
  tableRow: {
    rest: { backgroundColor: 'transparent' },
    hover: { backgroundColor: color.brandTint },
    delay: 60,
  },
  tableDot: {
    rest: { backgroundColor: color.borderStrong, transform: 'scale(0.7)' },
    hover: { backgroundColor: color.success, transform: 'scale(1)' },
    delay: 140,
  },
  kpiValueA: {
    rest: { ...GROW, transform: 'scaleX(0.45)' },
    hover: { transform: 'scaleX(1)' },
  },
  kpiValueB: {
    rest: { ...GROW, transform: 'scaleX(0.35)' },
    hover: { transform: 'scaleX(0.8)' },
    delay: 80,
  },
  kpiAccentA: {
    rest: { ...GROW, transform: 'scaleX(0.25)', opacity: 0.5 },
    hover: { transform: 'scaleX(1)', opacity: 1 },
    delay: 60,
  },
  kpiAccentB: {
    rest: { ...GROW, transform: 'scaleX(0.25)', opacity: 0.5 },
    hover: { transform: 'scaleX(0.65)', opacity: 1 },
    delay: 140,
  },
  chartBarA: {
    rest: { ...GROW, transform: 'scaleX(0.18)' },
    hover: { transform: 'scaleX(0.9)' },
  },
  chartBarB: {
    rest: { ...GROW, transform: 'scaleX(0.18)' },
    hover: { transform: 'scaleX(0.55)' },
    delay: 80,
  },
  chartBarC: {
    rest: { ...GROW, transform: 'scaleX(0.18)' },
    hover: { transform: 'scaleX(0.72)' },
    delay: 160,
  },
  factValue: {
    rest: { backgroundColor: color.borderStrong },
    hover: { backgroundColor: color.textSecondary },
  },
  factAccent: {
    rest: { transformOrigin: 'center top', transform: 'scaleY(0)', opacity: 0 },
    hover: { transform: 'scaleY(1)', opacity: 1 },
  },
  attachChip: {
    rest: { transform: 'translateX(-8px) scale(0.85)', opacity: 0 },
    hover: { transform: 'translateX(0) scale(1)', opacity: 1 },
    delay: 80,
  },
  sectionCard: {
    rest: { transform: 'translateY(0)', borderColor: color.border, boxShadow: '0 0 0 transparent' },
    hover: { transform: 'translateY(-2px)', borderColor: color.brand, boxShadow: LIFT_SHADOW },
  },
  splitRow: {
    rest: { backgroundColor: 'transparent' },
    hover: { backgroundColor: color.brandTint },
  },
  splitRowBar: {
    rest: { backgroundColor: color.borderStrong },
    hover: { backgroundColor: color.brand },
  },
  splitDetail: {
    rest: { transform: 'translateX(10px)', opacity: 0.35, borderColor: color.border },
    hover: { transform: 'translateX(0)', opacity: 1, borderColor: color.brand },
    delay: 80,
  },
  bannerWash: {
    rest: { opacity: 0.35 },
    hover: { opacity: 1 },
  },
  bannerDot: {
    rest: { transform: 'scale(1)' },
    hover: { transform: 'scale(1.3)' },
    delay: 80,
  },
  rawChevron: {
    rest: { transform: 'rotate(0deg)' },
    hover: { transform: 'rotate(90deg)' },
  },
  rawLines: {
    rest: { transformOrigin: 'center top', transform: 'scaleY(0.2)', opacity: 0 },
    hover: { transform: 'scaleY(1)', opacity: 1 },
    delay: 60,
  },
} as const satisfies Record<string, MiniState>

type MiniName = keyof typeof MINI

const MINI_NAMES = Object.keys(MINI) as MiniName[]

/**
 * Rest and hover states share this one style on purpose. Remix gives every `css()` style its own
 * cascade layer, and a later layer wins whatever the selector, so a part that set its own rest
 * state could never be moved by the tile's hover rule. A part's own style holds only what never
 * animates.
 */
function buildTriggerStyles(): Styles {
  const styles: Styles = { '& [data-mini]': { transition: TRANSITION } }
  for (const name of MINI_NAMES) {
    const state: MiniState = MINI[name]
    styles[`& [data-mini="${name}"]`] = Object.assign(
      { transitionDelay: `${state.delay ?? 0}ms` },
      state.rest,
    )
    const active = `&:hover [data-mini="${name}"], &:focus-visible [data-mini="${name}"]`
    styles[active] = state.hover
  }
  styles['@media (prefers-reduced-motion: reduce)'] = {
    '& [data-mini]': { transition: 'none' },
  }
  return styles
}

/**
 * Put this on the tile (a button) that contains a `BlockMiniPreview`. It gives every preview part
 * its rest state, and moves it to its hover state while the tile is hovered or focused.
 */
export const blockMiniTrigger = css(buildTriggerStyles())

function blockClass(style: Styles | undefined): ReturnType<typeof css> {
  return css(Object.assign({}, BLOCK, style))
}

/**
 * An animated part, addressed by the trigger through `data-mini`. `style` holds only what never
 * animates, so it cannot fight the part's rest or hover state.
 */
function part(name: MiniName, style?: Styles, children?: RemixNode): RemixNode {
  return (
    <span data-mini={name} mix={blockClass(style)}>
      {children}
    </span>
  )
}

/** A static layout box. */
function box(style: Styles, children?: RemixNode): RemixNode {
  return <span mix={blockClass(style)}>{children}</span>
}

/** A static skeleton bar. */
function bar(width: string, tone: string = color.borderStrong, height = 4): RemixNode {
  return box({ width, height: `${height}px`, borderRadius: '2px', background: tone, flexShrink: 0 })
}

const BLOCK = { display: 'block', boxSizing: 'border-box' } as const
const column = { display: 'flex', flexDirection: 'column', gap: '5px', minWidth: 0 } as const
const row = { display: 'flex', alignItems: 'center', gap: '5px', minWidth: 0 } as const
const card = {
  background: color.surface,
  border: `1px solid ${color.border}`,
  borderRadius: '4px',
} as const
const pill = { height: '14px', borderRadius: '7px' } as const

function formPreview(): RemixNode {
  const input = { ...row, height: '13px', padding: '0 4px', borderRadius: '3px' }
  const field = { ...input, background: color.surface, borderWidth: '1px', borderStyle: 'solid' }
  return box({ ...column, width: '100%' }, [
    part('formField', field, [
      part('formTyping', {
        width: '55%',
        height: '3px',
        borderRadius: '2px',
        background: color.text,
      }),
      box({ width: '1px', height: '7px', background: color.brand }),
    ]),
    box({ ...field, borderColor: color.borderStrong }, bar('35%', color.border, 3)),
    box(
      { ...row, justifyContent: 'flex-end' },
      part(
        'formCta',
        {
          ...row,
          justifyContent: 'center',
          width: '34px',
          height: '12px',
          borderRadius: '3px',
          background: color.action,
        },
        bar('16px', color.actionText, 2),
      ),
    ),
  ])
}

function actionsPreview(): RemixNode {
  const outlined = {
    ...pill,
    ...row,
    justifyContent: 'center',
    background: color.surface,
    borderWidth: '1px',
    borderStyle: 'solid',
  }
  return box({ ...row, width: '100%', justifyContent: 'center', gap: '6px' }, [
    part(
      'actionPrimary',
      {
        ...pill,
        ...row,
        justifyContent: 'center',
        width: '38px',
        height: '14px',
        background: color.action,
      },
      bar('18px', color.actionText, 2),
    ),
    part('actionSecond', { ...outlined, width: '32px' }, bar('14px', color.borderStrong, 2)),
    part('actionThird', { ...outlined, width: '32px' }, bar('14px', color.borderStrong, 2)),
  ])
}

function fileUploadPreview(): RemixNode {
  const zone = { ...column, alignItems: 'center', justifyContent: 'center', gap: '3px', flex: 1 }
  return box({ ...column, width: '100%', height: '100%', gap: '6px' }, [
    part(
      'uploadZone',
      {
        ...zone,
        borderWidth: '1px',
        borderStyle: 'dashed',
        borderRadius: '4px',
        background: color.surface,
      },
      [
        part('uploadArrow', { ...column, alignItems: 'center', gap: 0 }, [
          box({
            width: 0,
            height: 0,
            borderLeft: '4px solid transparent',
            borderRight: '4px solid transparent',
            borderBottom: `5px solid ${color.brand}`,
          }),
          box({ width: '2px', height: '6px', background: color.brand }),
        ]),
        bar('30px', color.border, 3),
      ],
    ),
    box(
      {
        height: '4px',
        borderRadius: '2px',
        background: color.border,
        overflow: 'hidden',
        flexShrink: 0,
      },
      part('uploadFill', {
        width: '100%',
        height: '100%',
        borderRadius: '2px',
        background: color.brand,
      }),
    ),
  ])
}

function tablePreview(): RemixNode {
  const line = { ...row, height: '10px', padding: '0 4px', borderRadius: '2px' }
  const plainRow = (width: string): RemixNode =>
    box({ ...line, borderTop: `1px solid ${color.border}` }, [
      bar(width, color.border, 3),
      box({ flex: 1 }),
      box({ width: '5px', height: '5px', borderRadius: '50%', background: color.border }),
    ])
  return box({ ...column, width: '100%', gap: '4px' }, [
    box(row, [
      part('tablePill', { width: '22px', height: '7px', borderRadius: '4px' }),
      box({ width: '18px', height: '7px', borderRadius: '4px', background: color.border }),
      box({ width: '14px', height: '7px', borderRadius: '4px', background: color.border }),
    ]),
    box({ ...card, ...column, gap: 0, overflow: 'hidden' }, [
      part('tableRow', line, [
        bar('46%', color.borderStrong, 3),
        box({ flex: 1 }),
        part('tableDot', { width: '5px', height: '5px', borderRadius: '50%' }),
      ]),
      plainRow('58%'),
      plainRow('38%'),
    ]),
  ])
}

function metricsPreview(): RemixNode {
  const kpi = (value: MiniName, accent: MiniName): RemixNode =>
    box({ ...card, ...column, flex: 1, padding: '6px', gap: '5px' }, [
      bar('50%', color.border, 3),
      part(value, { width: '100%', height: '7px', borderRadius: '2px', background: color.text }),
      part(accent, { width: '100%', height: '2px', borderRadius: '1px', background: color.brand }),
    ])
  return box({ ...row, width: '100%', gap: '6px', alignItems: 'stretch' }, [
    kpi('kpiValueA', 'kpiAccentA'),
    kpi('kpiValueB', 'kpiAccentB'),
  ])
}

function chartPreview(): RemixNode {
  const track = (name: MiniName): RemixNode =>
    box({ ...row, gap: '5px' }, [
      bar('14px', color.borderStrong, 3),
      box(
        {
          flex: 1,
          height: '7px',
          borderRadius: '2px',
          background: color.border,
          overflow: 'hidden',
        },
        part(name, { width: '100%', height: '100%', borderRadius: '2px', background: color.brand }),
      ),
    ])
  return box({ ...column, width: '100%', gap: '6px' }, [
    track('chartBarA'),
    track('chartBarB'),
    track('chartBarC'),
  ])
}

function factsPreview(): RemixNode {
  const fact = (width: string): RemixNode =>
    box({ ...column, gap: '3px' }, [
      bar('60%', color.border, 3),
      part('factValue', { width, height: '4px', borderRadius: '2px' }),
    ])
  const grid = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '7px 10px', flex: 1 }
  return box(
    { ...card, ...row, width: '100%', padding: '7px 8px 7px 0', gap: '6px', alignItems: 'stretch' },
    [
      part('factAccent', {
        width: '2px',
        borderRadius: '1px',
        background: color.brand,
        flexShrink: 0,
      }),
      box(grid, [fact('80%'), fact('55%'), fact('65%'), fact('90%')]),
    ],
  )
}

function attachmentsPreview(): RemixNode {
  const chip = { ...row, gap: '3px', height: '11px', padding: '0 5px', borderRadius: '6px' }
  return box({ ...card, ...column, width: '100%', padding: '7px', gap: '4px' }, [
    bar('85%', color.borderStrong, 2),
    bar('70%', color.border, 2),
    bar('78%', color.border, 2),
    box(
      { ...row, marginTop: '2px' },
      part(
        'attachChip',
        {
          ...chip,
          display: 'flex',
          background: color.brandTint,
          border: `1px solid ${color.brand}`,
        },
        [
          box({ width: '4px', height: '5px', borderRadius: '1px', background: color.brand }),
          bar('22px', color.brand, 2),
        ],
      ),
    ),
  ])
}

function sectionPreview(): RemixNode {
  const badge = {
    ...row,
    justifyContent: 'center',
    width: '13px',
    height: '13px',
    borderRadius: '50%',
    background: color.action,
    color: color.actionText,
    fontSize: typeScale.xxs,
    fontWeight: 700,
    lineHeight: 1,
    flexShrink: 0,
  }
  return box({ ...column, width: '100%', gap: '6px' }, [
    box(row, [box(badge, '1'), bar('44%', color.text, 4)]),
    part(
      'sectionCard',
      {
        ...column,
        gap: '4px',
        padding: '6px',
        marginLeft: '18px',
        borderRadius: '4px',
        borderWidth: '1px',
        borderStyle: 'solid',
        background: color.surface,
      },
      [bar('75%', color.borderStrong, 3), bar('50%', color.border, 3)],
    ),
  ])
}

function splitPreview(): RemixNode {
  const line = { ...row, height: '9px', padding: '0 4px', borderRadius: '2px' }
  return box({ ...row, width: '100%', gap: '6px', alignItems: 'stretch' }, [
    box({ ...card, ...column, flex: 6, padding: '4px', gap: '2px' }, [
      part(
        'splitRow',
        { ...line, display: 'flex' },
        part('splitRowBar', { width: '70%', height: '3px', borderRadius: '2px' }),
      ),
      box(line, bar('55%', color.border, 3)),
      box(line, bar('64%', color.border, 3)),
    ]),
    part(
      'splitDetail',
      {
        ...column,
        flex: 4,
        padding: '6px',
        gap: '4px',
        borderRadius: '4px',
        borderWidth: '1px',
        borderStyle: 'solid',
        background: color.surface,
      },
      [bar('70%', color.text, 4), bar('90%', color.border, 3), bar('60%', color.border, 3)],
    ),
  ])
}

function bannerPreview(): RemixNode {
  const shell = {
    ...row,
    position: 'relative',
    width: '100%',
    borderRadius: '4px',
    overflow: 'hidden',
  }
  return box({ ...shell, background: color.surface, border: `1px solid ${color.border}`, gap: 0 }, [
    part('bannerWash', { position: 'absolute', inset: 0, background: color.warningTint }),
    box({
      position: 'relative',
      alignSelf: 'stretch',
      width: '3px',
      background: color.warning,
      flexShrink: 0,
    }),
    box(
      {
        ...row,
        position: 'relative',
        flex: 1,
        padding: '8px 7px',
        gap: '6px',
        alignItems: 'flex-start',
      },
      [
        part('bannerDot', {
          width: '7px',
          height: '7px',
          borderRadius: '50%',
          background: color.warning,
          flexShrink: 0,
        }),
        box({ ...column, flex: 1, gap: '4px' }, [
          bar('60%', color.text, 4),
          bar('88%', color.borderStrong, 3),
        ]),
      ],
    ),
  ])
}

function rawResponsePreview(): RemixNode {
  const chevron = {
    width: '5px',
    height: '5px',
    borderRight: `1.5px solid ${color.textSecondary}`,
    borderBottom: `1.5px solid ${color.textSecondary}`,
    rotate: '-45deg',
    flexShrink: 0,
  }
  return box({ ...column, width: '100%', alignSelf: 'flex-start', gap: '5px' }, [
    box({ ...card, ...row, padding: '4px 6px', gap: '6px' }, [
      part(
        'rawChevron',
        { ...row, justifyContent: 'center', width: '8px', height: '8px' },
        box(chevron),
      ),
      bar('48%', color.borderStrong, 4),
    ]),
    part('rawLines', { ...column, display: 'flex', gap: '3px', paddingLeft: '8px' }, [
      bar('10px', color.borderStrong, 3),
      box({ ...row, paddingLeft: '8px' }, [
        bar('18px', color.brand, 3),
        bar('26px', color.border, 3),
      ]),
      box({ ...row, paddingLeft: '8px' }, [
        bar('24px', color.brand, 3),
        bar('14px', color.border, 3),
      ]),
      bar('10px', color.borderStrong, 3),
    ]),
  ])
}

type InputKind = Extract<BlockKind, 'form' | 'actions' | 'fileUpload' | 'decisionBar'>
type DataKind = Extract<BlockKind, 'table' | 'metrics' | 'chart' | 'facts' | 'attachments'>
type LayoutKind = Extract<BlockKind, 'section' | 'split' | 'tabs' | 'banner' | 'rawResponse'>

function decisionBarPreview(): RemixNode {
  return (
    <span mix={decisionRow}>
      <span mix={decisionApprovePill} />
      <span mix={decisionRejectPill} />
      <span mix={decisionSlaPill} />
    </span>
  )
}

function renderInputMini(kind: InputKind): RemixNode {
  switch (kind) {
    case 'form':
      return formPreview()
    case 'actions':
      return actionsPreview()
    case 'fileUpload':
      return fileUploadPreview()
    case 'decisionBar':
      return decisionBarPreview()
    default:
      return assertNever(kind)
  }
}

function renderDataMini(kind: DataKind): RemixNode {
  switch (kind) {
    case 'table':
      return tablePreview()
    case 'metrics':
      return metricsPreview()
    case 'chart':
      return chartPreview()
    case 'facts':
      return factsPreview()
    case 'attachments':
      return attachmentsPreview()
    default:
      return assertNever(kind)
  }
}

function renderLayoutMini(kind: LayoutKind): RemixNode {
  switch (kind) {
    case 'section':
      return sectionPreview()
    case 'split':
    case 'tabs':
      return splitPreview()
    case 'banner':
      return bannerPreview()
    case 'rawResponse':
      return rawResponsePreview()
    default:
      return assertNever(kind)
  }
}

function isInputKind(kind: BlockKind): kind is InputKind {
  return kind === 'form' || kind === 'actions' || kind === 'fileUpload' || kind === 'decisionBar'
}

function isLayoutKind(kind: Exclude<BlockKind, InputKind>): kind is LayoutKind {
  return (
    kind === 'section' ||
    kind === 'split' ||
    kind === 'tabs' ||
    kind === 'banner' ||
    kind === 'rawResponse'
  )
}

/**
 * One exhaustive switch per picker category keeps each within the complexity limit. A new block
 * kind fails to compile here until one of the three switches handles it.
 */
function renderMini(kind: BlockKind): RemixNode {
  if (isInputKind(kind)) {
    return renderInputMini(kind)
  }
  if (isLayoutKind(kind)) {
    return renderLayoutMini(kind)
  }
  return renderDataMini(kind)
}

/**
 * A miniature wireframe of a block. It is decoration: hidden from assistive technology and from
 * the pointer. It animates when an ancestor carrying `blockMiniTrigger` is hovered or focused.
 */
export function BlockMiniPreview(handle: Handle<BlockMiniPreviewProps>) {
  return () => (
    <span aria-hidden="true" data-mini-stage={handle.props.kind} mix={stage}>
      {renderMini(handle.props.kind)}
    </span>
  )
}

const stage = css({
  boxSizing: 'border-box',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  height: '52px',
  padding: '6px 8px',
  overflow: 'hidden',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  borderRadius: '5px',
  pointerEvents: 'none',
  userSelect: 'none',
})

const decisionRow = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
})

const decisionApprovePill = css({
  width: '30px',
  height: '13px',
  borderRadius: '999px',
  background: color.success,
})

const decisionRejectPill = css({
  width: '26px',
  height: '13px',
  borderRadius: '999px',
  border: `1.5px solid ${color.danger}`,
  background: color.dangerTint,
})

const decisionSlaPill = css({
  width: '18px',
  height: '11px',
  borderRadius: '4px',
  background: color.warningTint,
  border: `1px solid ${color.warning}`,
})
