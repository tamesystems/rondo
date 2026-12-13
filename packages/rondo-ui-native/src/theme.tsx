/** @jsxImportSource react */
import { createContext, useContext, useMemo, type ReactNode } from 'react'

import {
  nativeDarkColors,
  nativeDimensions,
  nativeLightColors,
  nativeShadows,
} from '@tamesystems/rondo-ui/native-tokens'

export type NativeThemeMode = 'light' | 'dark' | 'high-contrast'
export type NativeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'
export type OperatorFeedbackKind = 'success' | 'error'

export interface OperatorFeedback {
  readonly notify: (kind: OperatorFeedbackKind) => void
  /** Optional Text-to-Speech confirmation readback for eyes-free warehouse picking. */
  readonly speak?: ((text: string) => void) | undefined
}

export interface NativePalette {
  readonly bgBody: string
  readonly bgSurface: string
  readonly bgElevated: string
  readonly bgSelected: string
  readonly bgDisabled: string
  readonly border: string
  readonly borderStrong: string
  readonly borderFocus: string
  readonly textPrimary: string
  readonly textSecondary: string
  readonly textDisabled: string
  readonly brand: string
  readonly brandPressed: string
  readonly brandContrast: string
  readonly tonalBg: string
  readonly tonalFg: string
  readonly infoBg: string
  readonly infoFg: string
  readonly infoBorder: string
  readonly successBg: string
  readonly successFg: string
  readonly successBorder: string
  readonly warningBg: string
  readonly warningFg: string
  readonly warningBorder: string
  readonly dangerBg: string
  readonly dangerFg: string
  readonly dangerBorder: string
  readonly dangerSolid: string
  readonly dangerContrast: string
  readonly scrim: string
}

/** Rugged handheld spacing & touch geometry built on Kento Redwood numeric dp dimensions. */
export const handheldMetrics = {
  space1: nativeDimensions['spacing.1x'],
  space2: nativeDimensions['spacing.2x'],
  space3: nativeDimensions['spacing.3x'],
  space4: nativeDimensions['spacing.4x'],
  space5: nativeDimensions['spacing.5x'],
  space6: nativeDimensions['spacing.6x'],
  radiusSm: nativeDimensions['radius.sm'],
  radiusMd: nativeDimensions['radius.md'],
  radiusLg: nativeDimensions['radius.lg'],
  radiusXl: nativeDimensions['radius.xl'],
  radiusBadge: nativeDimensions['radius.badge'],
  /** Gloved warehouse thumb target (48dp Android Material / Zebra ergonomics). */
  touchTargetMin: 48,
  inputHeight: Math.max(48, nativeDimensions['size.textFieldHeight']),
  fontXs: nativeDimensions['font.size.body.xs'],
  fontSm: nativeDimensions['font.size.body.sm'],
  fontMd: nativeDimensions['font.size.body.md'],
  fontLg: nativeDimensions['font.size.body.lg'],
  fontXl: nativeDimensions['font.size.heading.xs'],
  fontHero: nativeDimensions['font.size.heading.lg'],
  shadowCard: nativeShadows['shadow.xs'],
  shadowSheet: nativeShadows['shadow.lg'],
} as const

const HIGH_CONTRAST_PALETTE: NativePalette = {
  bgBody: '#FFFFFF',
  bgSurface: '#FFFFFF',
  bgElevated: '#F3F4F6',
  bgSelected: '#DBEAFE',
  bgDisabled: '#E5E7EB',
  border: '#111827',
  borderStrong: '#000000',
  borderFocus: '#003B8E',
  textPrimary: '#000000',
  textSecondary: '#1F2937',
  textDisabled: '#4B5563',
  brand: '#003B8E',
  brandPressed: '#00245C',
  brandContrast: '#FFFFFF',
  tonalBg: '#DBEAFE',
  tonalFg: '#00245C',
  infoBg: '#DBEAFE',
  infoFg: '#00245C',
  infoBorder: '#003B8E',
  successBg: '#DCFCE7',
  successFg: '#14532D',
  successBorder: '#15803D',
  warningBg: '#FEF3C7',
  warningFg: '#78350F',
  warningBorder: '#B45309',
  dangerBg: '#FEE2E2',
  dangerFg: '#7F1D1D',
  dangerBorder: '#B91C1C',
  dangerSolid: '#B91C1C',
  dangerContrast: '#FFFFFF',
  scrim: 'rgba(0, 0, 0, 0.72)',
}

export function buildNativePalette(mode: NativeThemeMode): NativePalette {
  if (mode === 'high-contrast') {
    return HIGH_CONTRAST_PALETTE
  }
  const c = mode === 'dark' ? nativeDarkColors : nativeLightColors
  return {
    bgBody: c['core.bg.body'],
    bgSurface: c['core.bg.content'],
    bgElevated: c['core.neutral.secondary3'],
    bgSelected: c['core.bg.selected'],
    bgDisabled: c['core.disabled.1'],
    border: c['core.border.divider'],
    borderStrong: c['core.border.enabled'],
    borderFocus: c['core.border.focus'],
    textPrimary: c['core.text.primary'],
    textSecondary: c['core.text.secondary'],
    textDisabled: c['core.text.disabled'],
    brand: c['core.brand.1'],
    brandPressed: c['core.brand.3'],
    brandContrast: c['core.brand.contrast'],
    tonalBg: c['core.info.secondary2'],
    tonalFg: c['core.text.brand'],
    infoBg: c['core.info.secondary2'],
    infoFg: c['core.info.1'],
    infoBorder: c['core.info.secondary1'],
    successBg: c['core.success.secondary2'],
    successFg: c['core.text.success'],
    successBorder: c['core.success.secondary1'],
    warningBg: c['core.warning.secondary2'],
    warningFg: c['core.text.warning'],
    warningBorder: c['core.warning.secondary1'],
    dangerBg: c['core.danger.secondary2'],
    dangerFg: c['core.text.danger'],
    dangerBorder: c['core.danger.secondary1'],
    dangerSolid: c['core.danger.1'],
    dangerContrast: c['core.danger.contrast'],
    scrim: c['core.bg.scrim'],
  }
}

export interface ToneStyleColors {
  readonly bg: string
  readonly fg: string
  readonly border: string
}

export function resolveToneColors(palette: NativePalette, tone: NativeTone): ToneStyleColors {
  switch (tone) {
    case 'info':
      return { bg: palette.infoBg, fg: palette.infoFg, border: palette.infoBorder }
    case 'success':
      return { bg: palette.successBg, fg: palette.successFg, border: palette.successBorder }
    case 'warning':
      return { bg: palette.warningBg, fg: palette.warningFg, border: palette.warningBorder }
    case 'danger':
      return { bg: palette.dangerBg, fg: palette.dangerFg, border: palette.dangerBorder }
    case 'neutral':
      return { bg: palette.bgElevated, fg: palette.textSecondary, border: palette.border }
  }
}

export interface NativeThemeContextValue {
  readonly mode: NativeThemeMode
  readonly palette: NativePalette
}

const defaultTheme: NativeThemeContextValue = {
  mode: 'light',
  palette: buildNativePalette('light'),
}

const NativeThemeContext = createContext<NativeThemeContextValue>(defaultTheme)

const noopFeedback: OperatorFeedback = {
  notify: () => {},
}

const OperatorFeedbackContext = createContext<OperatorFeedback>(noopFeedback)

export function NativeThemeProvider({
  mode = 'light',
  feedback,
  children,
}: {
  readonly mode?: NativeThemeMode | undefined
  readonly feedback?: OperatorFeedback | undefined
  readonly children: ReactNode
}) {
  const theme = useMemo<NativeThemeContextValue>(
    () => ({ mode, palette: buildNativePalette(mode) }),
    [mode],
  )
  return (
    <NativeThemeContext.Provider value={theme}>
      <OperatorFeedbackContext.Provider value={feedback ?? noopFeedback}>
        {children}
      </OperatorFeedbackContext.Provider>
    </NativeThemeContext.Provider>
  )
}

export function useNativeTheme(): NativeThemeContextValue {
  return useContext(NativeThemeContext)
}

export function useOperatorFeedback(): OperatorFeedback {
  return useContext(OperatorFeedbackContext)
}
