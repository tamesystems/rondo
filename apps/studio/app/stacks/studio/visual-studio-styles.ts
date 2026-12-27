import { css } from 'remix/component'
import { color, elevation, font, tokens, typeScale, zIndex } from '@tamesystems/rondo-ui'

export type CanvasViewportMode = 'full' | 'e1' | 'cafeone' | 'handheld' | 'hmi' | 'print'
export const CAFEONE_WIDTH = 640

export const studioShell = css({
  display: 'flex',
  flexDirection: 'column',
  flex: '1 1 auto',
  background: color.surface,
  border: `1px solid ${color.border}`,
  borderRadius: '8px',
  overflow: 'hidden',
  minWidth: 0,
  // Focus mode shows the true-size frame edge to edge: the shell drops its side borders and
  // spans the viewport, so a 1000px E1 frame fits a 1000px window whatever padding the page adds.
  '&:has([data-studio-focus-mode="true"])': {
    width: '100vw',
    marginInline: 'calc(50% - 50vw)',
    borderInlineWidth: 0,
    borderRadius: 0,
  },
})

export const noticeStrip = css({
  padding: '8px 12px',
  borderBottom: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})

export const workspaceGrid = css({
  position: 'relative',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) 304px',
  flex: '1 1 0px',
  minHeight: '360px',
  minWidth: 0,
  '@media (min-width: 1240px)': {
    gridTemplateColumns: 'minmax(0, 1fr) 340px',
  },
})

export const workspaceCanvasOnly = css({
  gridTemplateColumns: 'minmax(0, 1fr)',
  '@media (min-width: 1240px)': {
    gridTemplateColumns: 'minmax(0, 1fr)',
  },
})

/** From 1400px the outline rail is wide enough for a nested block name such as `Branch / Plant Filter (MCU)`. */
export const ROOMY_OUTLINE = '@media (min-width: 1400px)'

export const workspaceOutlineOnly = css({
  gridTemplateColumns: 'minmax(0, 1fr)',
  '@media (min-width: 960px)': {
    gridTemplateColumns: '200px minmax(0, 1fr)',
  },
  '@media (min-width: 1240px)': {
    gridTemplateColumns: '228px minmax(0, 1fr)',
  },
  [ROOMY_OUTLINE]: { gridTemplateColumns: '264px minmax(0, 1fr)' },
})

export const workspaceWithOutline = css({
  '@media (min-width: 960px)': {
    gridTemplateColumns: '188px minmax(0, 1fr) 280px',
  },
  '@media (min-width: 1240px)': {
    gridTemplateColumns: '228px minmax(0, 1fr) 340px',
  },
  [ROOMY_OUTLINE]: { gridTemplateColumns: '264px minmax(0, 1fr) 340px' },
})

export const outlineScrim = css({
  display: 'none',
  '@media (max-width: 959px)': {
    display: 'block',
    position: 'absolute',
    inset: 0,
    background: tokens['core.disabled.2'],
    zIndex: zIndex.stickyActive,
  },
})

export const outlineHost = css({
  display: 'grid',
  minWidth: 0,
  minHeight: 0,
  '@media (max-width: 959px)': {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    width: '248px',
    zIndex: zIndex.floating,
    boxShadow: elevation.lg,
  },
})

export const canvasStage = css({
  background: color.surfaceSubtle,
  padding: '12px 16px',
  overflowY: 'auto',
  overflowX: 'auto',
  minWidth: 0,
  '@media (min-width: 1240px)': {
    padding: '18px 24px',
  },
  // Focus mode hides the stage scrollbar: its gutter would take 15px from a true-size 1000px frame.
  '&[data-studio-focus-mode="true"]': { padding: 0, scrollbarWidth: 'none' },
})

export const canvasFrame = css({
  display: 'grid',
  gap: '12px',
  width: '100%',
  maxWidth: '920px',
  margin: '0 auto',
  minWidth: 0,
  boxSizing: 'border-box',
})

export const headerTargetBtn = css({
  appearance: 'none',
  margin: '0 -8px',
  background: 'transparent',
  textAlign: 'left',
  fontFamily: 'inherit',
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '12px',
  padding: '6px 8px',
  borderRadius: '6px',
  cursor: 'pointer',
  border: '2px solid transparent',
  transition: 'border-color 120ms ease, background-color 120ms ease',
  '&:hover': { borderColor: color.brandTint, background: color.surface },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
  '@media (forced-colors: active)': {
    borderColor: 'Canvas',
    '&:hover': { borderColor: 'CanvasText' },
    '&:focus-visible': { outline: '2px solid Highlight' },
  },
})

export const headerTargetSelected = css({
  borderColor: color.brandHover,
  background: color.surface,
  '&:hover': { borderColor: color.brandHover, background: color.surface },
  '@media (forced-colors: active)': {
    borderColor: 'Highlight',
    '&:hover': { borderColor: 'Highlight' },
  },
})

export const cardHeaderText = css({ display: 'grid', gap: '2px', minWidth: 0 })

export const cardHeading = css({
  margin: 0,
  fontSize: typeScale.lg,
  fontWeight: 600,
  color: color.text,
  lineHeight: 1.3,
})

export const cardDesc = css({
  margin: 0,
  fontSize: typeScale.sm,
  color: color.textSecondary,
  lineHeight: 1.45,
})

export const cardSelectedPill = css({
  flexShrink: 0,
  padding: '2px 8px',
  borderRadius: '999px',
  background: color.brandHover,
  color: color.actionText,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  '@media (forced-colors: active)': {
    forcedColorAdjust: 'none',
    border: '1px solid Highlight',
    background: 'Highlight',
    color: 'HighlightText',
  },
})

export const addBlockBar = css({
  display: 'flex',
  justifyContent: 'center',
  paddingTop: '10px',
  borderTop: `1px dashed ${color.border}`,
})

export const pickerGroups = css({ display: 'grid', gap: '12px' })
export const pickerGroup = css({
  display: 'grid',
  gap: '6px',
  border: '1px solid transparent',
  '@media (forced-colors: active)': { borderColor: 'CanvasText' },
})
export const pickerGroupLabel = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  color: color.textSecondary,
})

export const pickerGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
  gap: '8px',
  '@media (max-width: 780px)': {
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  },
})

export const pickerGridFive = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
  gap: '8px',
  '@media (max-width: 780px)': {
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  },
})

export const pickerOption = css({
  all: 'unset',
  boxSizing: 'border-box',
  display: 'grid',
  width: '100%',
  alignContent: 'start',
  gap: '6px',
  padding: '8px 9px 10px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  borderRadius: '7px',
  cursor: 'pointer',
  transition: 'border-color 120ms ease, background-color 120ms ease',
  '&:hover': { borderColor: color.brand, background: color.brandTint },
  '&:focus-visible': { outline: `2px solid ${color.focus}` },
})

export const pickerOptionCard = css({
  display: 'grid',
  gap: '6px',
  alignContent: 'start',
})

export const pickerOptionDisabled = css({
  cursor: 'not-allowed',
  opacity: 0.72,
  '&:hover': { borderColor: color.border, background: color.surface },
})

export const pickerReason = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  lineHeight: 1.35,
})

export const pickerRefRow = css({
  display: 'grid',
  gap: '2px',
})

export const pickerRefLabel = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
})

export const pickerOptTop = css({
  display: 'flex',
  alignItems: 'center',
  gap: '7px',
})

export const pickerIconWrap = css({
  width: '24px',
  height: '24px',
  borderRadius: '5px',
  background: color.brandTint,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
})

export const pickerOptTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
export const pickerOptDesc = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  lineHeight: 1.35,
})

export const modalHint = css({ margin: '0 0 10px', fontSize: typeScale.sm, lineHeight: 1.45 })

export const promptPre = css({
  margin: 0,
  maxHeight: '320px',
  overflow: 'auto',
  padding: '12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  lineHeight: 1.5,
  whiteSpace: 'pre-wrap',
})
export const livePreviewStrip = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '6px 10px',
  borderRadius: '6px',
  background: color.brandTint,
  border: `1px solid ${color.brand}`,
})
export const livePreviewLabel = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.brandHover,
})
export const livePreviewControls = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
})
export const rowStepper = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '2px 4px',
  borderRadius: '5px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
export const rowStepBtn = css({
  appearance: 'none',
  margin: 0,
  padding: 0,
  width: '20px',
  height: '20px',
  borderRadius: '4px',
  border: 'none',
  background: 'transparent',
  color: color.text,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle },
  '&:focus-visible': { outline: `2px solid ${color.focus}` },
})
export const rowStepText = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
  padding: '0 2px',
})
export const canvasControlStrip = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px 8px',
  marginBottom: '8px',
  padding: '4px 8px',
  borderRadius: '6px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
export const viewportControls = css({
  display: 'inline-flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
})
export const frameWarning = css({
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
  fontSize: typeScale.xs,
  background: color.warningTint,
  color: color.warning,
  padding: '2px 6px',
  borderRadius: '4px',
})
export const frameReadoutPill = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.brandHover,
  background: color.brandTint,
  borderRadius: '999px',
  padding: '2px 7px',
  whiteSpace: 'nowrap',
})
export const frameReadoutOff = css({ color: color.warning, background: color.warningTint })
export const togglePill = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  height: '24px',
  padding: '0 8px',
  borderRadius: '5px',
  border: '1px solid transparent',
  background: 'transparent',
  color: color.textSecondary,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  '&:hover': { background: color.surfaceSubtle, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
export const togglePillActive = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  height: '24px',
  padding: '0 8px',
  borderRadius: '5px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brandHover,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-1px',
    borderColor: 'Highlight',
  },
})
export const canvasWorkSplit = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '12px',
  alignItems: 'start',
  minWidth: 0,
})
export const canvasWorkSplitOpen = css({
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  '@media (max-width: 820px)': {
    gridTemplateColumns: 'minmax(0, 1fr)',
  },
})
export const scenarioLabel = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
  whiteSpace: 'nowrap',
})
export const dockedPreviewPane = css({
  padding: '12px',
  borderRadius: '8px',
  border: `1px solid ${color.brand}`,
  background: color.surface,
  display: 'grid',
  gap: '10px',
  minWidth: 0,
  alignContent: 'start',
  position: 'sticky',
  top: 0,
  maxHeight: 'calc(100vh - 180px)',
  overflowY: 'auto',
})
export const dockedPreviewPill = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.brandHover,
  background: color.brandTint,
  borderRadius: '999px',
  padding: '2px 7px',
  whiteSpace: 'nowrap',
})
export const dockedPreviewHeader = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  paddingBottom: '8px',
  borderBottom: `1px solid ${color.border}`,
  fontSize: typeScale.xs,
})
export const dockedPreviewTitle = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.brandHover,
})
export const drawerContextShell = css({
  maxWidth: '540px',
  marginLeft: 'auto',
  marginRight: 0,
  padding: '16px',
  borderRadius: '10px',
  border: `2px solid ${color.brand}`,
  background: color.surface,
  boxShadow: elevation.lg,
})
export const drawerContextBanner = css({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  padding: '6px 10px',
  borderRadius: '6px',
  background: color.brandTint,
  color: color.brandHover,
  fontSize: typeScale.xs,
  fontWeight: 600,
})
export const canvasFrameE1 = css({
  maxWidth: '1000px',
  margin: '0 auto',
  padding: '16px',
  borderRadius: '8px',
  border: `1px dashed ${color.borderStrong}`,
  background: color.page,
})
export const canvasFrameCafeOne = css({
  maxWidth: `${CAFEONE_WIDTH}px`,
  margin: '0 auto',
  padding: '14px',
  borderRadius: '8px',
  border: `1px dashed ${color.brand}`,
  background: color.page,
})
export const inlineTitleInput = css({
  width: '100%',
  fontFamily: 'inherit',
  fontSize: typeScale.lg,
  fontWeight: 600,
  color: color.text,
  background: color.surface,
  border: `1px solid ${color.brand}`,
  borderRadius: '4px',
  padding: '3px 8px',
  outline: 'none',
})
export const inlineDescInput = css({
  width: '100%',
  fontFamily: 'inherit',
  fontSize: typeScale.sm,
  color: color.text,
  background: color.surface,
  border: `1px solid ${color.brand}`,
  borderRadius: '4px',
  padding: '4px 8px',
  outline: 'none',
})
export const canvasFramePrint = css({
  maxWidth: '794px',
  margin: '0 auto',
  padding: '28px 32px',
  borderRadius: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.md,
})
export const canvasFrameHandheld = css({
  maxWidth: '384px',
  margin: '0 auto',
  padding: '12px',
  borderRadius: '16px',
  border: `2px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.lg,
})
export const canvasFrameHmi = css({
  maxWidth: '1280px',
  margin: '0 auto',
  padding: '14px 16px',
  borderRadius: '10px',
  border: `2px solid ${color.headerBorder}`,
  background: color.surface,
})
export const undoToastBar = css({
  position: 'fixed',
  bottom: '16px',
  left: '50%',
  transform: 'translateX(-50%)',
  zIndex: zIndex.fixed,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '10px',
  padding: '8px 14px',
  borderRadius: '8px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  fontSize: typeScale.sm,
  fontWeight: 600,
  boxShadow: elevation.lg,
})
export const canvasFrameTrueE1 = css({
  width: '1000px',
  flex: '0 0 1000px',
  maxWidth: '1000px',
  boxSizing: 'border-box',
})
export const canvasFrameTrueCafeOne = css({
  width: `${CAFEONE_WIDTH}px`,
  maxWidth: `${CAFEONE_WIDTH}px`,
})
export const canvasFrameTrueHandheld = css({ width: '384px', maxWidth: '384px' })
export const canvasFrameTrueHmi = css({ width: '1280px', maxWidth: '1280px' })
export const canvasFrameTruePrint = css({ width: '794px', maxWidth: '794px' })

export const VIEWPORT_FRAME_STYLE: Record<CanvasViewportMode, ReturnType<typeof css> | undefined> =
  {
    full: undefined,
    e1: canvasFrameE1,
    cafeone: canvasFrameCafeOne,
    handheld: canvasFrameHandheld,
    hmi: canvasFrameHmi,
    print: canvasFramePrint,
  }

export const VIEWPORT_TRUE_SIZE_STYLE: Record<
  CanvasViewportMode,
  ReturnType<typeof css> | undefined
> = {
  full: undefined,
  e1: canvasFrameTrueE1,
  cafeone: canvasFrameTrueCafeOne,
  handheld: canvasFrameTrueHandheld,
  hmi: canvasFrameTrueHmi,
  print: canvasFrameTruePrint,
}
