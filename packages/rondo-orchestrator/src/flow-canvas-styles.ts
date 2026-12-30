import { css } from 'remix/component'
import { color, density, elevation, font, typeScale, zIndex } from '@tamesystems/rondo-ui'

// The dotted stage takes whatever height the pane leaves under a short flow.
export const canvasRoot = css({
  display: 'grid',
  gridTemplateRows: 'auto minmax(0, 1fr)',
  flex: '1 0 auto',
  gap: '6px',
  minWidth: 0,
})
// The toolbar wraps on the width of its own column, which a docked inspector can make narrow.
export const NARROW_CANVAS = '@container (max-width: 559px)'
export const canvasHeaderBox = css({
  containerType: 'inline-size',
  display: 'grid',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  overflow: 'visible',
  '& > :first-child': { borderTopLeftRadius: '7px', borderTopRightRadius: '7px' },
  '& > :last-child': { borderBottomLeftRadius: '7px', borderBottomRightRadius: '7px' },
})
export const analysisStrip = css({
  display: 'flex',
  flexWrap: 'nowrap',
  [NARROW_CANVAS]: { flexWrap: 'wrap' },
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '2px 8px',
  minHeight: '26px',
  padding: '0 10px',
  background: color.surfaceSubtle,
  // With no notice between them, the first row takes all the room the zoom row leaves, so the step search
  // reaches its full width in any system font.
  '& > :first-child:nth-last-child(2)': { flex: '1 1 auto' },
})
export const analysisRow = css({
  display: 'flex',
  alignItems: 'center',
  gap: '2px 8px',
  minWidth: 0,
  [NARROW_CANVAS]: { flexWrap: 'wrap' },
})
// Zoom and Fit are 24px targets (WCAG 2.2 Target Size Minimum). The zoom group gives up its padding, so
// with its border it is 26px and the toolbar row stays as tall as it was.
export const zoomTargets = css({
  '& button': { minHeight: '24px' },
  '& [role="group"] ~ button, & [role="group"] ~ span': { marginLeft: '-4px' },
  '& [role="group"] ~ button, & [role="group"] ~ span > button': {
    minWidth: '24px',
    padding: '2px 4px',
  },
  '& [role="group"]': { padding: '0 !important', gap: '0' },
  // The outer levels are the zoom buttons: − and + say which way, the level says where it lands.
  '& [role="group"] > button': { padding: '1px 2px', gap: '1px' },
  '& [role="group"] > :first-child::before': { content: '"−" / ""' },
  '& [role="group"] > :last-child::after': { content: '"+" / ""' },
})
export const lineageRibbon = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '5px',
  padding: '5px 10px',
  background: color.surface,
  borderTop: `1px solid ${color.border}`,
})
export const lineageLabel = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
})
export const traceInputsBtn = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '2px 8px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.text,
  fontSize: typeScale.xs,
  fontWeight: 500,
  fontFamily: 'inherit',
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand, color: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
export const varChipActive = css({
  borderColor: color.brand,
  background: color.brandTint,
  color: color.brand,
  fontWeight: 600,
})
export const varChipClear = css({
  appearance: 'none',
  padding: '2px 8px',
  borderRadius: '999px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brand,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { background: color.surface },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
export const varChipCount = css({
  fontFamily: 'inherit',
  fontSize: typeScale.xxs,
  fontVariantNumeric: 'tabular-nums',
  padding: '0 4px',
  borderRadius: '999px',
  background: color.surface,
  color: color.textSecondary,
})
export const searchGroup = css({
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
  flex: '1 1 96px',
})
export const searchField = css({
  display: 'flex',
  flex: '1 1 96px',
  maxWidth: '150px',
  minWidth: '96px',
})
export const statChip = css({
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
})
export const canvasStage = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  justifyItems: 'center',
  alignContent: 'start',
  gap: '0px',
  padding: '14px 10px 20px',
  borderRadius: '8px',
  backgroundColor: color.surfaceSubtle,
  backgroundImage: `radial-gradient(color-mix(in srgb, ${color.borderStrong} 42%, transparent) 1px, transparent 1px)`,
  backgroundSize: '20px 20px',
  overflowX: 'auto',
})
export const truncate = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } as const
export const pillKeep = css({ display: 'inline-flex', flex: '0 0 auto' })
export const metaLine = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '4px 8px',
  minWidth: 0,
})
// Takes only the room its neighbours leave, so they keep their full labels.
export const shrinkBadge = css({
  flex: '1 1 0',
  maxWidth: 'max-content',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  justifyItems: 'start',
  minWidth: 0,
  '& > span': { minWidth: 0 },
  '& svg': { flexShrink: 0 },
})
export const noShrink = css({ flex: '0 0 auto' })
export const pillHideNarrow = css({ '@container (max-width: 480px)': { display: 'none' } })
export const pillHideTight = css({ '@container (max-width: 300px)': { display: 'none' } })
export const pillMoreNarrow = css({
  display: 'none',
  '@container (min-width: 301px) and (max-width: 480px)': { display: 'inline-flex' },
})
export const pillMoreTight = css({
  display: 'none',
  '@container (max-width: 300px)': { display: 'inline-flex' },
})
export const terminalNode = css({
  containerType: 'inline-size',
  boxSizing: 'border-box',
  width: '100%',
  maxWidth: '580px',
  minHeight: '40px',
  borderRadius: density.radiusPill,
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.xs,
  color: color.text,
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
  '@media (forced-colors: active)': { border: '1px solid CanvasText' },
})
export const stepCardBody = css({
  display: 'grid',
  gap: '2px',
  textAlign: 'start',
  minWidth: 0,
  width: '100%',
})
export const emptyFlowPrompt = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
  padding: '4px 12px',
  borderRadius: density.radiusCard,
  background: color.surfaceSubtle,
})
export const terminalNodeSelected = css({
  borderColor: color.brand,
  boxShadow: `0 0 0 2px ${color.brandTint}`,
  '@media (forced-colors: active)': { outline: '2px solid Highlight', outlineOffset: '2px' },
})
export const terminalBody = css({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  minHeight: '40px',
  padding: '0 16px 0 8px',
  overflow: 'hidden',
  whiteSpace: 'nowrap',
})
export const terminalGlyph = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flex: '0 0 auto',
  width: '24px',
  height: '24px',
  borderRadius: density.radiusPill,
  background: color.brandTint,
})
export const terminalTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
export const summaryPill = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  height: '20px',
  padding: '0 8px',
  borderRadius: density.radiusPill,
  background: color.surfaceSubtle,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
  '@media (forced-colors: active)': { border: '1px solid CanvasText', background: 'none' },
})
export const edgeWrap = css({
  display: 'flex',
  justifyContent: 'center',
  alignItems: 'center',
  height: '22px',
})
export const stepTopBar = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  minWidth: 0,
})
export const stepBadgeGroup = css({
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: '5px',
  minWidth: 0,
  '& > span': { minWidth: 0 },
})
export const cardInlineActions = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  flexShrink: 0,
})
export const cardInspectBtn = css({
  appearance: 'none',
  padding: '2px 4px',
  borderRadius: '4px',
  border: 'none',
  background: 'transparent',
  color: color.brand,
  fontSize: typeScale.xs,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { color: color.brandHover, textDecoration: 'underline' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  '@container (max-width: 300px)': { display: 'none' },
})
export const cardActionBtn = css({
  appearance: 'none',
  order: 1,
  width: '24px',
  height: '24px',
  padding: 0,
  borderRadius: '6px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  fontSize: typeScale.sm,
  fontWeight: 700,
  lineHeight: 1,
  textAlign: 'center',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover, &[aria-expanded="true"]': { background: color.brandTint, color: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
export const cardMiniBtn = css({
  appearance: 'none',
  padding: '2px 6px',
  borderRadius: '4px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:disabled': { opacity: 0.4, cursor: 'default' },
  '&:hover:not(:disabled)': { borderColor: color.brand, color: color.brand },
})
export const stageCardMenuOpen = css({
  overflow: 'visible',
  zIndex: zIndex.dropdown,
})
export const stageActionMenu = css({
  position: 'absolute',
  top: '100%',
  right: 0,
  display: 'grid',
  gap: '1px',
  minWidth: '180px',
  maxHeight: '260px',
  overflowY: 'auto',
  padding: '4px',
  borderRadius: '6px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.sm,
  zIndex: zIndex.dropdown,
})
export const stageActionMenuHeading = css({
  padding: '2px 5px',
  fontSize: typeScale.xxs,
  fontWeight: 700,
  color: color.textSecondary,
})
export const stageActionMenuItem = css({
  appearance: 'none',
  padding: '3px 6px',
  borderRadius: '4px',
  border: 'none',
  background: 'transparent',
  color: color.text,
  fontSize: typeScale.xs,
  textAlign: 'left',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { background: color.brandTint, color: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
export const dragGripPill = css({
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 6px',
  borderRadius: '4px',
  border: `1px dashed ${color.borderStrong}`,
  background: color.surfaceSubtle,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  letterSpacing: '0.02em',
  cursor: 'grab',
  userSelect: 'none',
  '&:active': { cursor: 'grabbing' },
})
export const stepCardDraggable = css({
  cursor: 'grab',
  userSelect: 'none',
  '&:active': { cursor: 'grabbing' },
})
export const cardMiniDangerBtn = css({
  color: color.danger,
  '&:hover': { borderColor: color.danger, background: color.dangerRow },
})
export const stepCard = css({
  containerType: 'inline-size',
  boxSizing: 'border-box',
  textAlign: 'left',
  width: '100%',
  maxWidth: '100%',
  minWidth: 0,
  overflow: 'hidden',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  alignContent: 'start',
  gap: '5px',
  padding: '8px 12px',
  borderRadius: '8px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.xs,
  cursor: 'pointer',
  fontFamily: 'inherit',
  transition: 'border-color 120ms ease, box-shadow 120ms ease, opacity 120ms ease',
  '&:hover': { borderColor: color.brand },
  '&[data-dragging="true"]': {
    borderStyle: 'dashed',
    borderColor: color.brand,
    background: color.brandTint,
    boxShadow: 'none',
    '& > *': { opacity: 0.25 },
  },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
export const stepCardSelected = css({ borderColor: color.brand })
// The second border pixel comes out of the padding, so a match never shifts the card's content.
export const stepCardSearchMatch = css({
  border: `2px solid ${color.brand}`,
  padding: '7px 11px',
  background: color.brandTint,
})
export const stepCardTraced = css({
  borderColor: color.success,
  boxShadow: `0 0 0 1px ${color.success}`,
})
export const stepCardPaused = css({
  borderColor: color.brand,
  boxShadow: `0 0 0 2px color-mix(in srgb, ${color.brand} 25%, transparent)`,
})
export const stepCardLineageHit = css({ borderColor: color.brand, background: color.brandTint })
export const stepCardDimmed = css({ opacity: 0.42 })
export const stepTitle = css({
  whiteSpace: 'nowrap',
  ...truncate,
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.text,
})
export const stepDesc = css({
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  overflow: 'hidden',
  overflowWrap: 'anywhere',
  fontSize: typeScale.xs,
  color: color.textSecondary,
  lineHeight: 1.35,
})
export const sampleDescCell = css({ gridArea: '2 / 1' })
export const sampleMetaCell = css({ gridArea: '1 / 1', minWidth: 0 })
export const stepMetaRow = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '4px',
})
export const codeChip = css({
  ...truncate,
  flex: '0 1 auto',
  whiteSpace: 'nowrap',
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 6px',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  color: color.textSecondary,
})
export const metaMuted = css({ fontSize: typeScale.xs, color: color.textSecondary })
export const readOnlyMark = css({
  ...truncate,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
})
export const branchLabel = css({
  display: 'flex',
  alignItems: 'center',
  paddingLeft: '6px',
  boxSizing: 'border-box',
  fontSize: typeScale.xxs,
  fontWeight: 600,
})
export const branchPill = css({
  padding: '0 7px',
  lineHeight: '14px',
  borderRadius: density.radiusPill,
  border: '1px solid currentColor',
  background: color.surface,
  whiteSpace: 'nowrap',
  '&[data-lane-empty]': {
    borderStyle: 'dashed',
    background: 'transparent',
    opacity: 0.8,
  },
})
export const laneDropHint = css({
  display: 'none',
  ...truncate,
  marginLeft: '6px',
  color: color.textSecondary,
  whiteSpace: 'nowrap',
  '[data-flow-dragging="true"] [data-lane-empty] + &': { display: 'block' },
})
// A transform takes no room, so the spacer holds the zoomed size and the stage and its pane scroll over it.
export const stageSpacer = css({
  justifySelf: 'start',
  minWidth: '100%',
  width: 'calc(var(--flow-width) * var(--flow-zoom))',
  height: 'calc(var(--flow-height) * var(--flow-zoom))',
})
export const stageContent = css({
  display: 'grid',
  justifyItems: 'center',
  width: 'calc(100% / var(--flow-zoom))',
  transformOrigin: 'top left',
})
export const stageWorld = css({
  position: 'relative',
  margin: '0 auto',
  '&[data-flow-dragging="true"] [data-flow-insert-slot="true"]': {
    opacity: 0,
    visibility: 'hidden',
    pointerEvents: 'none',
  },
  // The floating drag card must not hide which lane it is over.
  '&[data-flow-dragging="true"] [data-lane-label]': { zIndex: zIndex.popover + 1 },
})
export const shown = { opacity: 1, maxWidth: 'none' } as const
export const stageCardLayout = css({
  '& div': { flexWrap: 'nowrap', minWidth: 0, overflow: 'hidden' },
  '& span, & code': { whiteSpace: 'nowrap' },
  '& [data-step-desc]': { whiteSpace: 'normal' },
  // A hidden control holds no room, so the badges beside it keep their full labels until it shows.
  '& [data-reveal-on-active]': { opacity: 0, maxWidth: 0, overflow: 'hidden' },
  '&:hover [data-reveal-on-active], &:focus-within [data-reveal-on-active]': shown,
  '&[data-selected] [data-reveal-on-active]': shown,
  '@media (hover: none)': { '& [data-reveal-on-active]': shown },
})
export const emptyFlow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '12px',
})
export const stageTerminalStart = css({
  display: 'flex',
  alignItems: 'flex-end',
  justifyContent: 'center',
})
export const stageTerminalEnd = css({
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'center',
})
export const edgeInteractiveWrap = css({
  position: 'relative',
  display: 'grid',
  justifyItems: 'center',
  gap: '4px',
  width: '100%',
  padding: '1px 0',
  borderRadius: '6px',
})
export const edgePlusBtn = css({
  position: 'relative',
  appearance: 'none',
  width: '18px',
  height: '18px',
  borderRadius: '999px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.textSecondary,
  fontSize: typeScale.xs,
  lineHeight: 1,
  fontWeight: 700,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  fontFamily: 'inherit',
  opacity: 0.72,
  '&::before': { content: '""', position: 'absolute', inset: '-4px' },
  '&:hover': {
    opacity: 1,
    borderColor: color.brand,
    color: color.brand,
    background: color.brandTint,
  },
  '&:focus-visible': { opacity: 1, outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
export const edgePlusActive = css({
  opacity: 1,
  borderColor: color.brand,
  background: color.brand,
  color: color.surface,
  '&:hover': { borderColor: color.brand, background: color.brand, color: color.surface },
})
