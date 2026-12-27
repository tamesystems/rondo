import { css } from 'remix/component'
import { color, density, elevation, font, typeScale, zIndex } from '@tamesystems/rondo-ui'

export const CHIP_NAME_CHARS = 16

export function resolveWorkbenchGridStyle(
  catalogCollapsed: boolean,
  inspectorCollapsed: boolean,
  inspectorWide: boolean,
  wireDocked: boolean,
) {
  if (catalogCollapsed && inspectorCollapsed) {
    return workbenchCenterOnly
  }
  if (!inspectorCollapsed && wireDocked) {
    return catalogCollapsed ? workbenchNoCatalogWire : workbenchGridWire
  }
  if (catalogCollapsed) {
    return inspectorWide ? workbenchNoCatalogWide : workbenchNoCatalog
  }
  if (inspectorCollapsed) {
    return workbenchNoInspector
  }
  return inspectorWide ? workbenchGridWide : workbenchGrid
}

export const impactStack = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '10px',
  minWidth: 0,
})
export const orchStudioShell = css({
  display: 'flex',
  flexDirection: 'column',
  flex: '1 1 auto',
  minHeight: 0,
  background: color.surface,
  border: `1px solid ${color.border}`,
  borderRadius: '8px',
  overflow: 'hidden',
  minWidth: 0,
  maxWidth: '100%',
})
export const studioChromeHeader = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  minWidth: 0,
  background: color.surface,
  borderBottom: `1px solid ${color.border}`,
})
export const envModePill = css({
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 8px',
  borderRadius: '999px',
  fontSize: typeScale.xs,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  flexShrink: 0,
})
export const envModeReadOnly = css({
  background: color.neutralTint,
  color: color.textSecondary,
  border: `1px solid ${color.border}`,
})
export const envModeAuthoring = css({
  background: color.brandTint,
  color: color.brandHover,
  border: `1px solid ${color.brand}`,
})
export const studioTopBar = css({
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '4px 8px',
  padding: '3px 10px',
  borderBottom: `1px solid ${color.border}`,
  minWidth: 0,
  '@media (max-width: 999px)': {
    flexWrap: 'wrap',
  },
})
export const studioTopLeft = css({
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: '6px',
  flex: '1 1 260px',
  minWidth: 0,
  overflow: 'hidden',
  '@media (max-width: 999px)': {
    flex: '1 1 100%',
  },
  '@media (max-width: 559px)': {
    flexWrap: 'wrap',
    overflow: 'visible',
  },
})
export const studioTopRight = css({
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: '5px',
  flexShrink: 0,
  minWidth: 0,
  '@media (max-width: 999px)': {
    flexWrap: 'wrap',
    flexShrink: 1,
    width: '100%',
  },
})
export const docTitleGroup = css({
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: '7px',
  minWidth: 0,
  overflow: 'hidden',
  '@media (max-width: 559px)': {
    flexWrap: 'wrap',
    overflow: 'visible',
  },
})
export const badgeNoShrink = css({
  display: 'inline-flex',
  flexShrink: 0,
})
export const monoHeaderId = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 6px',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  color: color.textSecondary,
  '@media (max-width: 1500px)': { display: 'none' },
})
export const mutedTiny = css({ fontSize: typeScale.xxs, color: color.textSecondary })
export const studioSubBar = css({
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '4px 8px',
  padding: '2px 10px',
  background: color.surface,
  minWidth: 0,
  overflowX: 'auto',
  scrollbarWidth: 'none',
  '&::-webkit-scrollbar': { display: 'none' },
  '@media (max-width: 999px)': {
    flexWrap: 'wrap',
    overflowX: 'visible',
  },
  '@media (max-width: 720px)': { gap: '4px' },
})
// Phones scroll these rows sideways; the right-edge fade shows there is more, and the padding lets the last control scroll clear of it.
export const narrowScrollCue = {
  flexWrap: 'nowrap',
  overflowX: 'auto',
  maxWidth: '100%',
  paddingRight: '24px',
  scrollbarWidth: 'none',
  maskImage: 'linear-gradient(to right, black calc(100% - 24px), transparent)',
  '& > *': { flexShrink: 0 },
} as const
export const subBarTabsWrap = css({
  flexShrink: 0,
  minWidth: 0,
  maxWidth: '100%',
  overflowX: 'auto',
  scrollbarWidth: 'none',
  '&::-webkit-scrollbar': { display: 'none' },
  '@media (max-width: 720px)': { flex: '1 1 0' },
  '@media (max-width: 639px)': narrowScrollCue,
})
export const subBarTools = css({
  '@media (max-width: 720px)': { flexWrap: 'nowrap', flexShrink: 0 },
  '@media (max-width: 599px)': { order: 1, flexBasis: '100%' },
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: '4px',
  padding: '1px 0',
  minWidth: 0,
  maxWidth: '100%',
})
export const undoRedoGroup = css({
  '@media (max-width: 720px)': { marginLeft: 'auto', gap: '3px' },
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  flexShrink: 0,
})
export const subDivider = css({
  width: '1px',
  height: '16px',
  background: color.border,
  margin: '0 2px',
})
export const subFootprintChip = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '2px 7px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
  // Chips give way first, so a crowded row shortens a name instead of pushing Undo and Redo out of view.
  minWidth: 0,
  '&:hover': { borderColor: color.brand, color: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
// The chips lay out as the toolbar row's own items.
export const footprintChipGroup = css({ display: 'contents' })
export const subFootprintWrite = css({
  borderColor: color.warning,
  color: color.warning,
})
export const monoTiny = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.text,
  maxWidth: `${CHIP_NAME_CHARS}ch`,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
export const monoWhole = css({ maxWidth: 'none' })
export const toolbarNoticeBox = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '8px',
  flex: '1 1 0',
  minWidth: 0,
  // Clear of Find a step and the zoom control. Two 14px lines and 1px above and below are all the row
  // can take while the first node still starts within 32% of a 1000×760 window.
  padding: '1px 8px',
  fontSize: typeScale.xs,
  lineHeight: '14px',
  color: color.brand,
})
export const toolbarNoticeText = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '0 8px',
  minWidth: 0,
  '& > span': { color: color.textSecondary },
})
export const toolbarNoticeAction = css({
  flex: '0 0 auto',
  padding: '2px 8px',
  borderColor: color.brand,
  color: color.brand,
})
export const subToolBtn = css({
  '@media (max-width: 720px)': { padding: '5px' },
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '4px 8px',
  borderRadius: '5px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.text,
  fontSize: typeScale.xs,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { borderColor: color.brand, color: color.brand, background: color.surface },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  '&:disabled, &:disabled:hover': {
    borderColor: color.border,
    background: color.surfaceSubtle,
    color: color.textSecondary,
    cursor: 'not-allowed',
  },
})
export const workbenchBase = {
  position: 'relative',
  display: 'grid',
  gridTemplateRows: 'minmax(0, 1fr)',
  flex: '1 1 auto',
  minHeight: 0,
  minWidth: 0,
} as const
export const workbenchGrid = css({
  ...workbenchBase,
  gridTemplateColumns: '248px minmax(0, 1fr) 400px',
  '@media (max-width: 1359px)': { gridTemplateColumns: 'minmax(0, 1fr) 400px' },
  '@media (max-width: 899px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
export const workbenchGridWide = css({
  ...workbenchBase,
  gridTemplateColumns: '248px minmax(0, 1fr) 640px',
  '@media (max-width: 1359px)': { gridTemplateColumns: 'minmax(0, 1fr) 640px' },
  '@media (max-width: 899px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
export const workbenchGridWire = css({
  ...workbenchBase,
  gridTemplateColumns: '248px minmax(0, 1fr) min(820px, calc(100% - 568px))',
  '@media (max-width: 1359px)': { gridTemplateColumns: 'minmax(0, 1fr) 400px' },
  '@media (max-width: 899px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
export const workbenchNoCatalog = css({
  ...workbenchBase,
  gridTemplateColumns: 'minmax(0, 1fr) 400px',
  '@media (max-width: 899px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
export const workbenchNoCatalogWide = css({
  ...workbenchBase,
  gridTemplateColumns: 'minmax(0, 1fr) 640px',
  '@media (max-width: 899px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
export const workbenchNoCatalogWire = css({
  ...workbenchBase,
  gridTemplateColumns: 'minmax(0, 1fr) min(820px, calc(100% - 320px))',
  '@media (max-width: 899px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
export const workbenchNoInspector = css({
  ...workbenchBase,
  gridTemplateColumns: '248px minmax(0, 1fr)',
  '@media (max-width: 1359px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
export const workbenchCenterOnly = css({
  ...workbenchBase,
  gridTemplateColumns: 'minmax(0, 1fr)',
})
// Each filter chip is a 24px target (WCAG 2.2 Target Size Minimum).
export const facetRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '3px',
  '& button': { minHeight: '24px' },
})
export const breadcrumbBar = css({
  display: 'inline-flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '5px',
  padding: '2px 7px',
  borderRadius: '5px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  fontSize: typeScale.xs,
})
export const crumbBackBtn = css({
  appearance: 'none',
  border: 'none',
  background: 'transparent',
  padding: '0 2px',
  color: color.text,
  fontWeight: 600,
  fontSize: typeScale.xs,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { color: color.brand },
})
export const crumbWrap = css({ display: 'inline-flex', alignItems: 'center', gap: '5px' })
export const crumbLink = css({
  appearance: 'none',
  border: 'none',
  background: 'transparent',
  padding: 0,
  color: color.brand,
  fontWeight: 600,
  fontSize: typeScale.xs,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { textDecoration: 'underline' },
})
export const inlineDrawerStrip = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
  padding: '7px 10px',
  borderRadius: '7px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
export const sidebar = css({
  display: 'flex',
  flexDirection: 'column',
  background: color.surface,
  borderRight: `1px solid ${color.border}`,
  minWidth: 0,
  minHeight: 0,
  overflow: 'hidden',
  '@media (max-width: 1359px)': {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    width: 'min(264px, 82vw)',
    zIndex: zIndex.drawer,
    boxShadow: elevation.lg,
  },
  '@media (max-width: 899px)': {
    position: 'static',
    width: 'auto',
    borderRight: 'none',
    boxShadow: 'none',
  },
})
export const catalogScrim = css({
  display: 'none',
  '@media (min-width: 900px) and (max-width: 1359px)': {
    display: 'block',
    position: 'absolute',
    inset: 0,
    zIndex: zIndex.drawer,
    background: color.scrim,
  },
})
export const sidebarTopControls = css({
  display: 'grid',
  gap: '7px',
  padding: '10px',
  borderBottom: `1px solid ${color.border}`,
  flexShrink: 0,
})
export const sidebarHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
})
export const railSectionTitle = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.textSecondary,
})
export const railStatusMeta = css({
  '@media (max-width: 899px)': { order: -1 },
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  whiteSpace: 'nowrap',
})
export const familyPickerRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '5px',
  minWidth: 0,
})
export const catalogFilterGroup = css({
  display: 'grid',
  gap: '4px',
})
export const catalogFilterLabel = css({
  fontSize: typeScale.xs,
  fontWeight: 500,
  color: color.textSecondary,
})
export const catalogList = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  padding: '8px',
  overflowY: 'auto',
  flex: 1,
  minHeight: 0,
  minWidth: 0,
})
export const catalogItemBtn = css({
  appearance: 'none',
  flexShrink: 0,
  textAlign: 'left',
  display: 'grid',
  gap: '3px',
  width: '100%',
  minWidth: 0,
  overflow: 'hidden',
  padding: '7px 8px',
  borderRadius: '6px',
  border: '1px solid transparent',
  background: 'transparent',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { background: color.surfaceSubtle, borderColor: color.border },
})
export const catalogItemActive = css({
  borderColor: color.brand,
  background: color.brandTint,
  '&:hover': { borderColor: color.brand, background: color.brandTint },
})
export const catalogItemFooter = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '3px 6px',
  minWidth: 0,
})
export const catalogItemName = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  lineHeight: '15px',
  color: color.text,
  minWidth: 0,
  overflow: 'hidden',
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  overflowWrap: 'anywhere',
})
export const catalogBadgeWrap = css({ flexShrink: 0, marginLeft: 'auto' })
export const catalogItemId = css({
  flexShrink: 0,
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.textSecondary,
})
export const catalogItemSub = css({
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  minWidth: 0,
  flex: '1 1 100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
export const mutedSmall = css({ fontSize: typeScale.xs, color: color.textSecondary })
export const centerPane = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
  padding: '12px 16px',
  background: color.surfaceSubtle,
  overflowY: 'auto',
  scrollbarGutter: 'stable',
  minWidth: 0,
  minHeight: 0,
})
export const centerStack = css({ display: 'grid', gap: '10px', minWidth: 0, alignContent: 'start' })
// The open tab and the Flow tab pass the pane's spare height down to the canvas, their last child.
// Their rows keep the pane's 10px rhythm: a component's Identity strip, its Reserve banner, its editor.
export const fillColumn = {
  display: 'flex',
  flexDirection: 'column',
  flex: '1 0 auto',
  gap: '10px',
  minWidth: 0,
}
export const centerTabPanel = css(fillColumn)
export const flowStack = css(fillColumn)
export const switchingBanner = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '5px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brandHover,
  fontSize: typeScale.xs,
  fontWeight: 600,
})
export const paneLoadingDim = css({
  opacity: 0.55,
  pointerEvents: 'none',
  transition: 'opacity 120ms ease',
})
export const inspectorPane = css({
  containerType: 'inline-size',
  display: 'grid',
  alignContent: 'start',
  gap: '8px',
  padding: '0 12px 12px',
  background: color.surface,
  borderLeft: `1px solid ${color.border}`,
  overflowY: 'auto',
  // Only tables scroll sideways: a child wider than the pane is clipped, never given a scrollbar.
  overflowX: 'hidden',
  minWidth: 0,
  minHeight: 0,
  // Inside a drawer the drawer body is the only scroller.
  '@media (max-width: 899px)': { borderLeft: 'none', overflow: 'visible' },
})
export const docTitle = css({
  margin: 0,
  fontSize: density.bodyFontSize,
  fontWeight: 700,
  color: color.text,
  whiteSpace: 'nowrap',
  flexShrink: 0,
  maxWidth: '32ch',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  '@media (max-width: 720px)': { flexShrink: 1 },
})
export const actionMenu = css({
  position: 'absolute',
  top: '100%',
  right: 0,
  zIndex: zIndex.dropdown,
  display: 'grid',
  gap: '4px',
  padding: '6px',
  borderRadius: density.radiusCard,
  background: color.surface,
  boxShadow: elevation.lg,
})
export const headerActions = css({
  position: 'relative',
  minWidth: 0,
  maxWidth: '100%',
  display: 'flex',
  flexWrap: 'nowrap',
  alignItems: 'center',
  gap: '5px',
  '@media (max-width: 999px)': {
    flexWrap: 'wrap',
  },
})
export const emptyCenter = css({
  padding: '28px',
  borderRadius: '8px',
  border: `1px dashed ${color.borderStrong}`,
  textAlign: 'center',
  color: color.textSecondary,
  fontSize: typeScale.sm,
})
export const readOnlyJsonPre = css({
  margin: 0,
  padding: '12px',
  borderRadius: '8px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  lineHeight: 1.5,
  overflowX: 'auto',
  maxHeight: '420px',
  color: color.text,
})
