/** @jsxImportSource react */
import { createContext, useContext, useMemo, type ReactNode } from 'react'

import { resolveTokens as resolveNativeTokens, tokens as nativeTokens } from './kento-tokens.ts'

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
  space1: nativeTokens['spacing.1x'],
  space2: nativeTokens['spacing.2x'],
  space3: nativeTokens['spacing.3x'],
  space4: nativeTokens['spacing.4x'],
  space5: nativeTokens['spacing.5x'],
  space6: nativeTokens['spacing.6x'],
  radiusSm: nativeTokens['radius.sm'],
  radiusMd: nativeTokens['radius.md'],
  radiusLg: nativeTokens['radius.lg'],
  radiusXl: nativeTokens['radius.xl'],
  radiusBadge: nativeTokens['radius.badge'],
  /** Gloved warehouse thumb target (48dp Android Material / Zebra ergonomics). */
  touchTargetMin: 48,
  inputHeight: Math.max(48, nativeTokens['size.textFieldHeight']),
  fontXs: nativeTokens['font.size.body.xs'],
  fontSm: nativeTokens['font.size.body.sm'],
  fontMd: nativeTokens['font.size.body.md'],
  fontLg: nativeTokens['font.size.body.lg'],
  fontXl: nativeTokens['font.size.heading.xs'],
  fontHero: nativeTokens['font.size.heading.lg'],
  shadowCard: nativeTokens['shadow.xs'],
  shadowSheet: nativeTokens['shadow.lg'],
} as const

function selectNativeColors(mode: NativeThemeMode) {
  return resolveNativeTokens({ theme: mode })
}

export function buildNativePalette(mode: NativeThemeMode): NativePalette {
  const c = selectNativeColors(mode)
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
