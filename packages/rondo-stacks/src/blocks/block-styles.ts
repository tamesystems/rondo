import { css } from 'remix/component'

import { color, density, elevation, font, tokens, zIndex, typeScale } from '@tamesystems/rondo-ui'

export const stackGap = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '12px',
  minWidth: 0,
})
export const singleColumn = css({ display: 'grid', gap: '12px', minWidth: 0 })
export const fieldAddRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-start',
  marginTop: '-4px',
})
export const actionRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
  alignItems: 'center',
})
/** Matches inside a handheld or HMI `StackRenderer`. */
export const TOUCH_VIEWPORT = ':is([data-e1-viewport="handheld"], [data-e1-viewport="hmi"])'
/** A form's button row. On a touch viewport every button takes a full row and the hint reads at body size. */
export const formActionRow = css({
  [`${TOUCH_VIEWPORT} & > button`]: { flex: '1 1 100%' },
})
export const requiredHint = css({ flex: '1 1 100%', margin: 0, fontSize: density.bodyFontSize })
/** What a confirmed write touches, in small type beside its button. On a touch viewport it takes a row of its own at body size. */
export const writeCueNote = css({
  margin: 0,
  fontSize: typeScale.xs,
  [`${TOUCH_VIEWPORT} &`]: { flex: '1 1 100%', fontSize: density.bodyFontSize },
})
/** A required field carries an asterisk after its label on every viewport. */
export const requiredField = css({
  '& label[for]::after': { content: '" *"', color: color.dangerText },
})
/**
 * A read-only filter form: its one row of fields and its buttons share a line, and the buttons
 * wrap below when they do not fit. The fields sit just before the button row, which comes last.
 */
export const filterFormRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'end',
  gap: '12px',
  minWidth: 0,
  '& > *': { flex: '1 1 100%', minWidth: 0 },
  '& > :nth-last-child(2)': { flex: '1 1 320px' },
  '& > :last-child': { flex: '0 1 auto' },
})
export const tableTopBar = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
  minHeight: '36px',
  alignItems: 'center',
  justifyContent: 'space-between',
  boxSizing: 'border-box',
})
/** On a phone the search and tools join the filter's row when they fit, and wrapped tools start at the left edge. */
export const tableTopBarPhone = css({ justifyContent: 'flex-start' })
export const tableTopBarSelected = css({
  height: '36px',
  padding: '0 10px',
  borderRadius: '6px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
})
export const emptyState = css({ margin: 0, fontSize: typeScale.sm, padding: '8px 0' })

export const selectableBox = css({
  position: 'relative',
  alignSelf: 'start',
  borderRadius: '6px',
  outline: '1px solid transparent',
  outlineOffset: '4px',
  transition: 'outline-color 80ms ease, background-color 80ms ease',
  cursor: 'pointer',
  '&:hover': { outline: `1px solid ${color.focus}` },
  '&:hover > [data-canvas-microbar="true"], &:focus-within > [data-canvas-microbar="true"], &[data-edit-selected="true"] > [data-canvas-microbar="true"]':
    {
      opacity: 1,
      pointerEvents: 'auto',
    },
  '&:focus-visible': { outline: `2px solid ${color.focus}` },
  '@media (forced-colors: active)': {
    outlineColor: 'Canvas',
    '&:hover': { outlineColor: 'CanvasText' },
    '&:focus-visible': { outline: '2px solid Highlight' },
  },
})
export const microToolbar = css({
  position: 'absolute',
  top: '-12px',
  right: '8px',
  zIndex: zIndex.sticky,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '2px',
  padding: '2px 4px',
  borderRadius: '6px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.sm,
  opacity: 0,
  pointerEvents: 'none',
  transition: 'opacity 120ms ease',
})
export const microToolBtn = css({
  appearance: 'none',
  margin: 0,
  width: '22px',
  height: '22px',
  padding: 0,
  borderRadius: '4px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
export const microToolDanger = css({
  '&:hover': { background: color.dangerTint, color: color.dangerText },
})
export const microToolMoveBtn = css({
  appearance: 'none',
  margin: 0,
  height: '22px',
  padding: '0 7px',
  borderRadius: '4px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  fontFamily: font.family,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
export const selectableSelected = css({
  outline: `2px solid ${color.brand}`,
  outlineOffset: '4px',
  '&:hover': { outline: `2px solid ${color.brand}` },
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    '&:hover': { outline: '2px solid Highlight' },
  },
})
export const draggableCursor = css({
  cursor: 'grab',
  touchAction: 'none',
  userSelect: 'none',
  '&:active': { cursor: 'grabbing' },
})
export const dragGhostBox = css({
  opacity: 0.28,
  outline: `2px dashed ${color.brand}`,
  outlineOffset: '4px',
  background: color.brandTint,
})
export const dragGhostCell = css({
  opacity: 0.35,
  background: color.brandTint,
  outline: `1px dashed ${color.brand}`,
})
export const conditionalBox = css({
  opacity: 0.72,
  outline: `1px dashed ${color.borderStrong}`,
})
export const selectionPill = css({
  position: 'absolute',
  top: '-15px',
  left: '2px',
  zIndex: zIndex.sticky,
  padding: '1px 7px',
  borderRadius: '999px',
  background: color.brandHover,
  color: color.actionText,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  letterSpacing: '0.02em',
  lineHeight: 1.5,
  pointerEvents: 'none',
  '@media (forced-colors: active)': {
    forcedColorAdjust: 'none',
    border: '1px solid Highlight',
    background: 'Highlight',
    color: 'HighlightText',
  },
})
export const inlineRenameFloat = css({
  position: 'absolute',
  top: '-16px',
  left: '2px',
  zIndex: zIndex.stickyActive,
  display: 'inline-flex',
  alignItems: 'center',
  background: color.surface,
  borderRadius: '6px',
  boxShadow: elevation.md,
})
export const inlineRenameInput = css({
  width: '220px',
  height: '26px',
  padding: '0 8px',
  borderRadius: '6px',
  border: `2px solid ${color.brand}`,
  background: color.surface,
  color: color.text,
  fontFamily: 'inherit',
  fontSize: typeScale.sm,
  fontWeight: 600,
  outline: 'none',
})
export const inertInnerStyle = css({ pointerEvents: 'none' })

export const factsCard = css({ padding: '16px', display: 'grid', gap: '12px' })
export const factsTitle = css({
  margin: 0,
  fontSize: density.bodyFontSize,
  fontWeight: 600,
  color: color.text,
})
export const factsGrid = css({
  margin: 0,
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
  gap: '12px 16px',
})
export const factItem = css({ display: 'grid', gap: '2px' })
export const factLabel = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  fontWeight: 500,
})
export const factValue = css({
  margin: 0,
  fontSize: density.bodyFontSize,
  fontWeight: 600,
  color: color.text,
  fontVariantNumeric: 'tabular-nums',
})
export const factPreviewValue = css({
  color: color.textSecondary,
  fontWeight: 500,
})

export const tableStyle = css({
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: 'var(--e1-font-body, 13px)',
  fontVariantNumeric: 'tabular-nums',
})
export const thStyle = css({
  position: 'sticky',
  top: 0,
  zIndex: zIndex.sticky,
  textAlign: 'left',
  padding: '8px 10px',
  height: density.rowHeight,
  background: color.surfaceSubtle,
  borderBottom: `1px solid ${color.border}`,
  boxShadow: `inset 0 -1px 0 ${color.border}`,
  color: color.textSecondary,
  fontWeight: 600,
  whiteSpace: 'nowrap',
})
export const thSortable = css({
  padding: '4px 6px',
})
export const thSortBtn = css({
  appearance: 'none',
  margin: 0,
  padding: '4px 6px',
  borderRadius: '4px',
  border: 'none',
  background: 'transparent',
  font: 'inherit',
  color: 'inherit',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  cursor: 'pointer',
  transition: 'background-color 120ms ease, color 120ms ease',
  '&:hover': { background: tokens['core.disabled.1'], color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}` },
})
export const thSortActive = css({
  color: color.text,
})
export const tableLeftControls = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
  minWidth: 0,
})
export const tableRightControls = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
  marginLeft: 'auto',
})
/** On a phone the tools sit straight in the top bar: search and `Tools` can join the filter's row, and opened tools wrap under it. */
export const tableRightControlsPhone = css({ display: 'contents' })
/** Search and `Tools` stay on one line at the row's end: on the filter's row when it has their width, else on a row they fill. The search box asks for 104px and takes what `Tools` leaves. */
export const searchToolsGroup = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: '8px',
  flex: '1 1 auto',
  minWidth: 0,
})
export const searchBoxWrap = css({
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
})
export const searchBoxFill = css({ flex: '1 1 auto', width: '104px', minWidth: 0 })
export const searchIconSlot = css({
  position: 'absolute',
  left: '9px',
  display: 'inline-flex',
  pointerEvents: 'none',
})
export const searchInput = css({
  font: 'inherit',
  fontSize: typeScale.sm,
  height: '32px',
  width: '164px',
  maxWidth: '100%',
  padding: '0 10px 0 30px',
  border: `1px solid ${color.borderStrong}`,
  borderRadius: '4px',
  backgroundColor: color.surface,
  color: color.text,
  '&:hover': { borderColor: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
export const thEditable = css({
  padding: '4px 6px',
  '&:hover': { background: color.brandTint, color: color.brandHover },
})
export const thSelected = css({
  padding: '4px 6px',
  background: color.brandTint,
  color: color.brandHover,
  boxShadow: `inset 0 -2px 0 ${color.brand}`,
})
export const thButton = css({
  all: 'unset',
  display: 'inline-flex',
  alignItems: 'center',
  padding: '4px 6px',
  borderRadius: '4px',
  cursor: 'pointer',
  font: 'inherit',
  color: 'inherit',
  '&:focus-visible': { outline: `2px solid ${color.focus}` },
})
export const trStyle = css({
  height: density.rowHeight,
  '&:hover': { background: color.surfaceSubtle },
})
export const tdStyle = css({
  padding: '2px 10px',
  minHeight: density.rowHeight,
  borderBottom: `1px solid ${color.border}`,
  color: color.text,
  whiteSpace: 'nowrap',
})
/** The Action column is as wide as its buttons, kept on one line; the data columns take the spare width. */
export const actionColumn = css({ width: '1%', whiteSpace: 'nowrap' })
export const thNumeric = css({ textAlign: 'right' })
export const thCompact = css({ width: '96px', maxWidth: '112px' })
export const thWide = css({ minWidth: '220px' })
export const tdNumeric = css({ textAlign: 'right' })
export const trChecked = css({ background: color.brandTint })
export const trEdited = css({
  background: color.warningTint,
  '&:hover': { background: color.warningTint },
})
export const trActiveSelected = css({
  background: color.brandTint,
  boxShadow: `inset 3px 0 0 ${color.brand}`,
  '&:hover': { background: color.brandTint },
})
export const trClickable = css({
  cursor: 'pointer',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-2px' },
})
export const trRuleDanger = css({
  background: color.dangerRow,
  boxShadow: `inset 3px 0 0 ${color.danger}`,
  '&:hover': { background: color.dangerTint },
})
export const trRuleWarning = css({
  background: color.warningTint,
  boxShadow: `inset 3px 0 0 ${color.warning}`,
  '&:hover': { background: color.warningTint },
})
export const trRuleSuccess = css({
  background: color.successTint,
  boxShadow: `inset 3px 0 0 ${color.success}`,
  '&:hover': { background: color.successTint },
})
export const trRuleInfo = css({
  background: color.brandTint,
  boxShadow: `inset 3px 0 0 ${color.brand}`,
  '&:hover': { background: color.brandTint },
})
export const cellInputInvalid = css({
  borderColor: color.danger,
  background: color.dangerRow,
})
export const gridValidationBar = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '6px 10px',
  borderRadius: '6px',
  background: color.dangerTint,
  color: color.dangerText,
  fontSize: typeScale.xs,
})
export const gridValidationText = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
})
export const checkboxCell = css({ width: '40px', textAlign: 'center', padding: '6px 8px' })
export const checkboxInput = css({
  width: density.checkboxSize,
  height: density.checkboxSize,
  accentColor: color.brand,
  cursor: 'pointer',
})
export const bulkBar = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px 12px',
  padding: '8px 12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  transition: 'background-color 120ms ease, border-color 120ms ease',
  '@media print': { display: 'none' },
})
export const bulkBarActive = css({
  background: color.brandTint,
  borderColor: color.brand,
})
export const bulkCountText = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.text })
export const bulkBtns = css({ display: 'flex', alignItems: 'center', gap: '6px' })
export const pagerBar = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px 12px',
  paddingTop: '4px',
  '@media print': { display: 'none' },
})
export const pagerInfo = css({ fontSize: typeScale.xs, fontVariantNumeric: 'tabular-nums' })
export const pagerBtns = css({ display: 'flex', alignItems: 'center', gap: '8px' })
export const pagerPage = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
  fontVariantNumeric: 'tabular-nums',
})
export const metricsSection = css({ display: 'grid', gap: '6px', minWidth: 0 })
export const metricsGrid = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
  // Desktop tiles share a row from 120px each and stop growing at 240px.
  '& > *': { flex: '1 1 120px', maxWidth: '240px', boxSizing: 'border-box' },
  '[data-e1-viewport="handheld"] &': {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    '& > *': { maxWidth: 'none' },
  },
})
export const metricCard = css({
  padding: '8px 12px',
  display: 'grid',
  gap: '2px',
})
export const metricLabel = css({
  fontSize: typeScale.xs,
  fontWeight: 500,
  color: color.textSecondary,
})
export const metricValue = css({
  fontSize: typeScale.xl,
  fontWeight: 700,
  lineHeight: 1.2,
  color: color.text,
  fontVariantNumeric: 'tabular-nums',
})
export const metricErrorText = css({
  fontSize: typeScale.xs,
  color: color.dangerText,
  lineHeight: 1.35,
})

export const rawCard = css({ padding: '12px 16px' })
export const uploadCard = css({ padding: '14px 16px', display: 'grid', gap: '8px' })
export const uploadHeader = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '10px 12px',
})
export const uploadTitleWrap = css({ display: 'grid', gap: '2px', minWidth: 0 })
export const uploadDesc = css({ margin: 0, fontSize: typeScale.xs, lineHeight: 1.4 })
export const uploadActions = css({ display: 'flex', alignItems: 'center', gap: '6px' })
export const uploadBtnLabel = css({
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  height: '32px',
  padding: '0 13px',
  borderRadius: '4px',
  border: `1px solid ${color.action}`,
  background: color.action,
  color: color.actionText,
  fontSize: typeScale.sm,
  fontWeight: 600,
  cursor: 'pointer',
  transition: 'background-color 120ms ease, border-color 120ms ease',
  '&:hover': { background: color.actionHover, borderColor: color.actionHover },
  '&:focus-within': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
export const uploadBtnDisabled = css({ opacity: 0.65, cursor: 'default' })
export const hiddenFileInput = css({
  position: 'absolute',
  width: '1px',
  height: '1px',
  padding: 0,
  margin: '-1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
  opacity: 0,
})
export const uploadMetaLine = css({ margin: 0, fontSize: typeScale.xs })
export const uploadErrorText = css({
  margin: 0,
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.dangerText,
})
export const rawSummary = css({
  cursor: 'pointer',
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.text,
})
export const rawPre = css({
  margin: '12px 0 0',
  padding: '12px',
  background: color.surfaceSubtle,
  borderRadius: '4px',
  fontSize: typeScale.xs,
  lineHeight: 1.45,
  overflow: 'auto',
  maxHeight: '280px',
  fontFamily: font.mono,
})
export const cellInput = css({
  width: '100%',
  minWidth: '72px',
  height: '28px',
  padding: '0 6px',
  borderRadius: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  boxSizing: 'border-box',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-1px' },
  '&:disabled': { opacity: 0.6, background: color.surfaceSubtle },
})
export const cellInputNumeric = css({ textAlign: 'right', fontVariantNumeric: 'tabular-nums' })
export const cellSelect = css({
  width: '100%',
  minWidth: '84px',
  height: '28px',
  padding: '0 6px',
  borderRadius: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  boxSizing: 'border-box',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-1px' },
})
export const bulkBarWrap = css({ display: 'grid', gap: '6px' })
export const bulkFillRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
  padding: '6px 10px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
export const bulkFillLabel = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.textSecondary,
})
export const bulkFillSelect = css({
  height: '28px',
  padding: '0 8px',
  borderRadius: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
})
export const bulkFillInput = css({
  height: '28px',
  width: '140px',
  padding: '0 8px',
  borderRadius: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
})
export const rowActionGroup = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
})
export const removeRowBtn = css({
  appearance: 'none',
  margin: 0,
  padding: '4px 8px',
  borderRadius: '4px',
  border: 'none',
  background: 'transparent',
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 500,
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  cursor: 'pointer',
  transition: 'background-color 120ms ease, color 120ms ease',
  '&:hover:not(:disabled)': { background: color.dangerTint, color: color.dangerText },
  '&:disabled': { opacity: 0.45, cursor: 'not-allowed' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
export const emptyRowWrap = css({
  display: 'grid',
  gap: '8px',
  padding: '14px 16px',
})
export const chartCard = css({
  padding: '14px 16px',
  display: 'grid',
  gap: '12px',
})
export const chartBarList = css({
  margin: 0,
  padding: 0,
  listStyle: 'none',
  display: 'grid',
  gap: '8px',
})
export const chartBarRow = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(88px, 160px) 1fr auto',
  alignItems: 'center',
  gap: '10px',
  fontSize: typeScale.xs,
})
export const chartBarLabel = css({
  color: color.text,
  fontWeight: 500,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  '@media (forced-colors: active)': {
    color: 'CanvasText',
  },
})
export const chartBarTrack = css({
  height: '12px',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  overflow: 'hidden',
  '@media (forced-colors: active)': {
    border: '1px solid CanvasText',
  },
})
export const chartBarFill = css({
  height: '100%',
  borderRadius: '4px',
  transition: 'width 180ms ease',
  '@media (forced-colors: active)': {
    forcedColorAdjust: 'none',
    background: 'Highlight',
  },
})
export const chartBarVal = css({
  fontVariantNumeric: 'tabular-nums',
  fontWeight: 600,
  color: color.textSecondary,
  minWidth: '52px',
  textAlign: 'right',
  '@media (forced-colors: active)': {
    color: 'CanvasText',
  },
})
export const chartVerticalGrid = css({
  display: 'grid',
  gridAutoFlow: 'column',
  gridAutoColumns: 'minmax(56px, 1fr)',
  gap: '10px',
  alignItems: 'end',
  paddingTop: '4px',
})
export const chartColItem = css({
  display: 'grid',
  gap: '6px',
  justifyItems: 'center',
})
export const chartColVal = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  fontVariantNumeric: 'tabular-nums',
  color: color.textSecondary,
  '@media (forced-colors: active)': {
    color: 'CanvasText',
  },
})
export const chartColTrack = css({
  width: '28px',
  height: '120px',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  overflow: 'hidden',
  display: 'flex',
  alignItems: 'flex-end',
  '@media (forced-colors: active)': {
    border: '1px solid CanvasText',
  },
})
export const chartColFill = css({
  width: '100%',
  borderRadius: '4px 4px 0 0',
  transition: 'height 180ms ease',
  '@media (forced-colors: active)': {
    forcedColorAdjust: 'none',
    background: 'Highlight',
  },
})
export const chartColLabel = css({
  fontSize: typeScale.xxs,
  color: color.text,
  maxWidth: '80px',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  textAlign: 'center',
  '@media (forced-colors: active)': {
    color: 'CanvasText',
  },
})
export const splitGrid = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '16px',
  alignItems: 'start',
})
export const splitEqual = css({
  '@container (min-width: 780px)': {
    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  },
})
export const splitWideLeft = css({
  '@container (min-width: 780px)': {
    gridTemplateColumns: 'minmax(0, 1.45fr) minmax(0, 1fr)',
  },
})
export const splitWideRight = css({
  '@container (min-width: 780px)': {
    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.45fr)',
  },
})
export const splitRightPane = css({
  '@container (min-width: 780px)': {
    position: 'sticky',
    top: '12px',
  },
})
export const attachCard = css({
  padding: '14px 16px',
  display: 'grid',
  gap: '12px',
  minWidth: 0,
  containerType: 'inline-size',
})
export const attachHeader = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  minWidth: 0,
})
export const attachNotePre = css({
  margin: 0,
  padding: '10px 12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  lineHeight: 1.5,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  color: color.text,
})
export const attachList = css({
  margin: 0,
  padding: 0,
  listStyle: 'none',
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
  minWidth: 0,
})
export const attachItem = css({
  display: 'grid',
  gap: 0,
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  fontSize: typeScale.xs,
  color: color.text,
  minWidth: 0,
  overflow: 'hidden',
  transition: 'border-color 120ms ease, background-color 120ms ease',
})
export const attachLink = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  color: color.accent,
  textDecoration: 'none',
  fontWeight: 500,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  '&:hover': { textDecoration: 'underline' },
})
export const attachComposer = css({
  display: 'grid',
  gap: '8px',
  paddingTop: '10px',
  borderTop: `1px solid ${color.border}`,
  minWidth: 0,
})
export const emptyContainerBox = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '10px',
  padding: '12px 14px',
  borderRadius: '6px',
  border: `1px dashed ${color.borderStrong}`,
  background: color.surfaceSubtle,
})
export const emptyContainerText = css({
  fontSize: typeScale.xs,
  lineHeight: 1.4,
})
export const attachUploadRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px 12px',
  paddingTop: '8px',
  borderTop: `1px solid ${color.border}`,
})
export const attachUploadBtn = css({
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '5px 10px',
  borderRadius: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  fontSize: typeScale.sm,
  fontWeight: 600,
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle },
  '&:focus-within': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
export const attachUploadDisabled = css({ opacity: 0.55, pointerEvents: 'none' })
export const attachUploadHint = css({ fontSize: typeScale.xs })
export const fullSpanField = css({ gridColumn: '1 / -1' })
export const tdCompact = css({ fontSize: typeScale.sm })
export const tfootRow = css({
  background: color.surfaceSubtle,
  borderTop: `2px solid ${color.borderStrong}`,
})
export const tfootCell = css({
  padding: '8px 12px',
  fontSize: typeScale.sm,
  color: color.text,
  whiteSpace: 'nowrap',
})
export const tfootLabel = css({
  fontSize: typeScale.xs,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
  color: color.textSecondary,
})
export const tableViewPanel = css({
  display: 'grid',
  gap: '8px',
  padding: '10px 12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
export const tableViewRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
})
export const tableViewColsRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
})
export const tableViewLabel = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
  color: color.textSecondary,
  minWidth: '58px',
})
export const tableViewPills = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '5px',
})
export const tableViewSpacer = css({ flex: 1 })
export const tableViewChip = css({
  appearance: 'none',
  margin: 0,
  padding: '3px 9px',
  borderRadius: '999px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.textSecondary,
  font: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 500,
  cursor: 'pointer',
  '&:disabled': { opacity: 0.45, cursor: 'default' },
})
export const tableViewChipActive = css({
  background: color.brandTint,
  borderColor: color.brand,
  color: color.brandHover,
  fontWeight: 600,
})
export const tableViewCustomDot = css({
  width: '6px',
  height: '6px',
  borderRadius: '999px',
  background: color.brand,
  display: 'inline-block',
})
export const chartHeaderRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  flexWrap: 'wrap',
})
export const chartFilterChip = css({
  appearance: 'none',
  margin: 0,
  padding: '3px 8px',
  borderRadius: '999px',
  border: 'none',
  background: color.brandTint,
  color: color.brandHover,
  font: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  cursor: 'pointer',
})
export const chartColBtn = css({
  appearance: 'none',
  margin: 0,
  padding: '4px',
  border: 'none',
  borderRadius: '4px',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  '&:disabled': { cursor: 'default' },
})
export const chartBarLi = css({ listStyle: 'none', margin: 0, padding: 0 })
export const chartBarBtn = css({
  appearance: 'none',
  width: '100%',
  margin: 0,
  padding: '3px 4px',
  border: 'none',
  borderRadius: '4px',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  '&:disabled': { cursor: 'default' },
})
export const chartClickable = css({
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
export const chartSelectedItem = css({
  background: color.brandTint,
  borderRadius: '5px',
})
export const chartDimmedItem = css({ opacity: 0.45 })
export const metricHeaderRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
})
export const metricCardWarning = css({
  background: color.warningTint,
  borderColor: color.warning,
})
export const metricCardCritical = css({
  background: color.dangerTint,
  borderColor: color.danger,
})
export const metricCardBtn = css({
  appearance: 'none',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
  transition: 'border-color 120ms ease, box-shadow 120ms ease',
  '&:hover': {
    borderColor: color.brand,
    boxShadow: `0 2px 6px color-mix(in srgb, ${color.brand} 12%, transparent)`,
  },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
export const metricCardActive = css({
  borderColor: color.brand,
  boxShadow: `0 0 0 2px ${color.brandTint}`,
})
export const savedQueriesBar = css({
  display: 'grid',
  gap: '6px',
  paddingBottom: '6px',
  borderBottom: `1px solid ${color.border}`,
})
export const savedQueriesRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
})
export const savedQueriesLabel = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
  color: color.textSecondary,
})
export const savedQueryPillWrap = css({
  display: 'inline-flex',
  alignItems: 'center',
  borderRadius: '999px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surfaceSubtle,
  overflow: 'hidden',
})
export const savedQueryPillBtn = css({
  appearance: 'none',
  margin: 0,
  padding: '3px 8px',
  border: 'none',
  background: 'transparent',
  color: color.text,
  font: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 500,
  cursor: 'pointer',
  '&:hover': { background: color.brandTint, color: color.brandHover },
})
export const savedQueryDelBtn = css({
  appearance: 'none',
  margin: 0,
  padding: '3px 6px 3px 2px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  cursor: 'pointer',
  '&:hover': { color: color.dangerText },
})
export const savedQueryComposer = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
})
export const savedQueryInput = css({
  height: '28px',
  padding: '0 8px',
  borderRadius: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  font: 'inherit',
  fontSize: typeScale.sm,
  minWidth: '180px',
})
export const mapperBox = css({
  display: 'grid',
  gap: '10px',
  paddingTop: '10px',
  borderTop: `1px solid ${color.border}`,
})
export const mapperGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
  gap: '10px',
})
export const mapperPreviewWrap = css({
  display: 'grid',
  gap: '4px',
  padding: '8px 10px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
})
export const mapperPreviewTitle = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
  color: color.textSecondary,
})
export const mapperPreviewGrid = css({ display: 'grid', gap: '3px' })
export const mapperPreviewRow = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  color: color.text,
})
export const mapperActions = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
  alignItems: 'center',
})
export const springboardGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
  gap: '10px',
})
export const springboardTile = css({
  appearance: 'none',
  margin: 0,
  padding: '12px 14px',
  textAlign: 'left',
  font: 'inherit',
  display: 'grid',
  alignContent: 'start',
  gap: '6px',
  cursor: 'pointer',
  transition: 'border-color 120ms ease, background-color 120ms ease',
  '&:hover:not(:disabled)': { borderColor: color.brand, background: color.brandTint },
  '&:disabled': { opacity: 0.5, cursor: 'not-allowed' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
export const springboardTop = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
export const springboardTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
export const springboardDesc = css({ fontSize: typeScale.xs, lineHeight: 1.4 })
export const springboardAddTile = css({
  appearance: 'none',
  margin: 0,
  padding: '14px',
  borderRadius: '8px',
  border: `1px dashed ${color.borderStrong}`,
  background: color.surfaceSubtle,
  color: color.brand,
  font: 'inherit',
  fontSize: typeScale.sm,
  fontWeight: 600,
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand, background: color.brandTint },
})
export const inspectWrapper = css({
  position: 'relative',
  borderRadius: '8px',
  outline: '2px dashed transparent',
  outlineOffset: '2px',
  cursor: 'crosshair',
  transition: 'outline-color 100ms ease',
  '&:hover': { outlineColor: color.brand },
  '&:focus-visible': { outlineColor: color.focus },
})
export const inspectTag = css({
  position: 'absolute',
  top: '-9px',
  right: '8px',
  zIndex: zIndex.sticky,
  padding: '1px 7px',
  borderRadius: '999px',
  background: color.brand,
  color: color.actionText,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  pointerEvents: 'none',
})
export const inspectInner = css({ pointerEvents: 'none' })
export const inspectSubBox = css({
  position: 'relative',
  borderRadius: '6px',
  outline: '1.5px dashed transparent',
  outlineOffset: '2px',
  cursor: 'crosshair',
  transition: 'outline-color 100ms ease',
  '&:hover': { outlineColor: color.brandHover },
  '&:hover > span': { opacity: 1 },
  '&:focus-visible': { outlineColor: color.focus },
})
export const inspectSubTag = css({
  position: 'absolute',
  top: '-8px',
  right: '4px',
  zIndex: zIndex.stickyActive,
  padding: '0 6px',
  borderRadius: '999px',
  background: color.brandHover,
  color: color.actionText,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  pointerEvents: 'none',
  opacity: 0,
  transition: 'opacity 100ms ease',
})
export const thInspectable = css({
  cursor: 'crosshair',
  '&:hover': { background: color.brandTint, color: color.brandHover },
})
export const qbeRowStyle = css({
  background: color.surfaceSubtle,
  '@media print': { display: 'none' },
})
export const qbeCell = css({
  padding: '4px 6px',
  borderBottom: `1px solid ${color.border}`,
  fontWeight: 400,
})
export const qbeInput = css({
  width: '100%',
  minWidth: '64px',
  boxSizing: 'border-box',
  height: '26px',
  padding: '0 7px',
  borderRadius: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  font: 'inherit',
  fontSize: typeScale.xs,
  '&::placeholder': { color: color.textSecondary, opacity: 0.7 },
  '&:focus': {
    outline: `2px solid ${color.focus}`,
    outlineOffset: '-1px',
    borderColor: color.brand,
  },
})
export const pasteNoticeRow = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  alignSelf: 'start',
  padding: '4px 10px',
  borderRadius: '6px',
  background: color.successTint,
  color: color.text,
  fontSize: typeScale.xs,
  fontWeight: 500,
})
export const pasteDismissBtn = css({
  appearance: 'none',
  margin: 0,
  padding: '2px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
})
export const groupHeaderTr = css({
  background: color.surfaceSubtle,
})
export const groupHeaderFlex = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  flexWrap: 'wrap',
})

export const groupActionsWrap = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  flexWrap: 'wrap',
})

export const groupHeaderTd = css({
  padding: '6px 10px',
  borderBottom: `1px solid ${color.border}`,
})
export const groupToggleBtn = css({
  appearance: 'none',
  margin: 0,
  padding: '2px 4px',
  border: 'none',
  borderRadius: '4px',
  background: 'transparent',
  color: color.text,
  font: 'inherit',
  fontSize: typeScale.sm,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  cursor: 'pointer',
  '&:hover': { color: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
export const groupColTag = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  fontWeight: 500,
})
export const groupValueLabel = css({
  fontWeight: 600,
  color: color.text,
})
export const groupCountPill = css({
  padding: '1px 7px',
  borderRadius: '999px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
})
export const groupSubtotalTd = css({
  padding: '6px 10px',
  borderBottom: `1px solid ${color.border}`,
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
})
export const donutLayout = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '18px',
})
export const donutRingWrap = css({
  position: 'relative',
  width: '144px',
  height: '144px',
  flexShrink: 0,
})
export const donutSvg = css({
  width: '144px',
  height: '144px',
  display: 'block',
})
export const donutSliceClickable = css({
  cursor: 'pointer',
  transition: 'stroke-width 120ms ease, opacity 120ms ease',
})
export const donutCenter = css({
  position: 'absolute',
  inset: 0,
  display: 'grid',
  alignContent: 'center',
  justifyItems: 'center',
  pointerEvents: 'none',
  textAlign: 'center',
  padding: '0 22px',
})
export const donutTotalVal = css({
  fontSize: typeScale.sm,
  fontWeight: 700,
  color: color.text,
  fontVariantNumeric: 'tabular-nums',
  lineHeight: 1.2,
  maxWidth: '94px',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
export const donutTotalLabel = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  color: color.textSecondary,
})
export const donutLegend = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  flex: '1 1 200px',
  display: 'grid',
  gap: '4px',
})
export const donutLegendBtn = css({
  appearance: 'none',
  margin: 0,
  width: '100%',
  padding: '5px 8px',
  border: 'none',
  borderRadius: '6px',
  background: 'transparent',
  font: 'inherit',
  textAlign: 'left',
  display: 'grid',
  gridTemplateColumns: '10px minmax(0, 1fr) auto auto',
  alignItems: 'center',
  gap: '8px',
})
export const donutSwatch = css({
  width: '10px',
  height: '10px',
  borderRadius: '50%',
  display: 'inline-block',
})
export const donutLegendName = css({
  fontSize: typeScale.sm,
  fontWeight: 500,
  color: color.text,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
export const donutLegendShare = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
})

export const handheldFieldWrap = css({ display: 'grid', gap: '4px' })
export const sigCanvasStyle = css({
  width: '100%',
  maxWidth: '320px',
  height: '100px',
  borderRadius: '6px',
  border: `1px dashed ${color.border}`,
  background: color.surface,
  cursor: 'crosshair',
  touchAction: 'none',
})
export const quantityRow = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  gap: '8px',
  alignItems: 'end',
})
export const quantityInputWrap = css({ minWidth: 0 })
export const quantityStepGroup = css({
  display: 'flex',
  gap: '4px',
  paddingBottom: '2px',
  // Touch steppers are square and as tall as the 52px quantity input beside them.
  // Each css() class has its own cascade layer, so only `!important` overrides what the button sets.
  [`${TOUCH_VIEWPORT} &`]: { paddingBottom: 0 },
  [`${TOUCH_VIEWPORT} & button`]: {
    minWidth: density.controlHeight,
    height: `${density.controlHeight} !important`,
  },
})
export const scanRow = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  gap: '8px',
  alignItems: 'end',
})
export const scanActionGroup = css({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  paddingBottom: '2px',
  // An empty field disables Scan; its border stays 3:1 against the page so the button is still found.
  // Each css() class has its own cascade layer, so only `!important` overrides what the button sets.
  '& button:disabled': { borderColor: `${color.borderStrong} !important` },
  // On a touch screen Scan is as tall as the input beside it and sits on the same line.
  [`${TOUCH_VIEWPORT} &`]: { paddingBottom: 0 },
  [`${TOUCH_VIEWPORT} & button`]: { height: `${density.controlHeight} !important` },
})
export const handheldCardList = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '8px',
})
export const handheldRowCard = css({
  padding: '10px 12px',
  display: 'grid',
  gap: '8px',
})
export const handheldCardHead = css({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  alignItems: 'flex-start',
  gap: '8px',
  minWidth: 0,
})
export const handheldCardTitleGroup = css({ display: 'grid', gap: '2px', minWidth: 0 })
export const handheldCardTitle = css({
  fontSize: typeScale.sm,
  color: color.text,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
export const handheldCardSub = css({ fontSize: typeScale.xs, color: color.textSecondary })
export const handheldCardRight = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
  maxWidth: '100%',
  overflow: 'hidden',
})
export const handheldCardMetric = css({
  fontSize: typeScale.sm,
  fontVariantNumeric: 'tabular-nums',
  color: color.text,
})
export const handheldDetailGrid = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '6px 12px',
  fontSize: typeScale.xs,
  color: color.text,
})
export const handheldDetailItem = css({ display: 'inline-flex', gap: '4px' })
export const handheldDetailLabel = css({ color: color.textSecondary })
export const handheldCardActions = css({ display: 'grid', gap: '6px', minWidth: 0 })

export const ghostDiffAddedBox = css({
  outline: `2px dashed ${color.successText}`,
  outlineOffset: '2px',
  background: color.successTint,
  borderRadius: '8px',
})
export const ghostDiffModifiedBox = css({
  outline: `2px dashed ${color.brand}`,
  outlineOffset: '2px',
  background: color.brandTint,
  borderRadius: '8px',
})
export const ghostDiffRemovedBox = css({
  outline: `2px dashed ${color.dangerText}`,
  outlineOffset: '2px',
  background: color.dangerTint,
  opacity: 0.72,
  borderRadius: '8px',
})
export const ghostDiffPillBase = css({
  position: 'absolute',
  top: '-9px',
  left: '10px',
  padding: '1px 7px',
  borderRadius: '999px',
  fontSize: typeScale.xxs,
  fontWeight: 700,
  letterSpacing: '0.02em',
  pointerEvents: 'none',
  zIndex: zIndex.dropdown,
})
export const ghostDiffPillAdded = css({
  background: color.successTint,
  color: color.successText,
  border: `1px solid ${color.successText}`,
})
export const ghostDiffPillModified = css({
  background: color.brandTint,
  color: color.brand,
  border: `1px solid ${color.brand}`,
})
export const ghostDiffPillRemoved = css({
  background: color.dangerTint,
  color: color.dangerText,
  border: `1px solid ${color.dangerText}`,
})
export const emptyEditorColChips = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
  minWidth: 0,
})
export const emptyEditorColChip = css({
  appearance: 'none',
  margin: 0,
  padding: '3px 8px',
  borderRadius: '4px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.text,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand, background: color.brandTint, color: color.brandHover },
  '&:focus-visible': { outline: `2px solid ${color.focus}` },
})
