/** @jsxImportSource react */
import type { ReactNode } from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'

import {
  handheldMetrics as m,
  resolveToneColors,
  useNativeTheme,
  type NativePalette,
  type NativeTone,
} from './theme.tsx'

export type NativeTextVariant = 'body' | 'meta' | 'label' | 'heading' | 'title' | 'metric'

function resolveTextColor(
  palette: NativePalette,
  variant: NativeTextVariant,
  tone: NativeTone | undefined,
): string {
  if (tone !== undefined) {
    return resolveToneColors(palette, tone).fg
  }
  return variant === 'meta' ? palette.textSecondary : palette.textPrimary
}

export function NativeText({
  variant = 'body',
  tone,
  children,
  numberOfLines,
  testID,
}: {
  readonly variant?: NativeTextVariant | undefined
  readonly tone?: NativeTone | undefined
  readonly children: ReactNode
  readonly numberOfLines?: number | undefined
  readonly testID?: string | undefined
}) {
  const { palette } = useNativeTheme()
  const color = resolveTextColor(palette, variant, tone)
  return (
    <Text numberOfLines={numberOfLines} style={[textStyles[variant], { color }]} testID={testID}>
      {children}
    </Text>
  )
}

const textStyles = StyleSheet.create({
  body: { fontSize: m.fontMd, lineHeight: 22, fontWeight: '400' },
  meta: { fontSize: m.fontSm, lineHeight: 19, fontWeight: '400' },
  label: { fontSize: m.fontSm, lineHeight: 18, fontWeight: '600' },
  heading: { fontSize: m.fontLg, lineHeight: 24, fontWeight: '700' },
  title: { fontSize: m.fontXl, lineHeight: 26, fontWeight: '700' },
  metric: {
    fontSize: m.fontHero,
    lineHeight: 38,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
})

export function Surface({
  children,
  testID,
}: {
  readonly children: ReactNode
  readonly testID?: string | undefined
}) {
  const { palette } = useNativeTheme()
  return (
    <View
      style={[
        styles.surface,
        { backgroundColor: palette.bgSurface, borderColor: palette.border },
        m.shadowCard,
      ]}
      testID={testID}
    >
      {children}
    </View>
  )
}

export type NativeButtonVariant = 'filled' | 'tonal' | 'outline' | 'text' | 'danger'

interface ButtonColors {
  readonly bg: string
  readonly border: string
  readonly fg: string
}

function resolveButtonColors(
  palette: NativePalette,
  variant: NativeButtonVariant,
  disabled: boolean,
): ButtonColors {
  if (disabled) {
    return { bg: palette.bgDisabled, border: palette.border, fg: palette.textDisabled }
  }
  switch (variant) {
    case 'filled':
      return { bg: palette.brand, border: palette.brand, fg: palette.brandContrast }
    case 'danger':
      return { bg: palette.dangerSolid, border: palette.dangerSolid, fg: palette.dangerContrast }
    case 'tonal':
      return { bg: palette.tonalBg, border: palette.infoBorder, fg: palette.tonalFg }
    case 'outline':
      return { bg: palette.bgSurface, border: palette.borderStrong, fg: palette.textPrimary }
    case 'text':
      return { bg: 'transparent', border: 'transparent', fg: palette.brand }
  }
}

export interface NativeButtonProps {
  readonly label: string
  readonly onPress: () => void
  readonly variant?: NativeButtonVariant | undefined
  readonly disabled?: boolean | undefined
  readonly busy?: boolean | undefined
  readonly busyLabel?: string | undefined
  readonly fullWidth?: boolean | undefined
  readonly compact?: boolean | undefined
  readonly accessibilityLabel?: string | undefined
  readonly testID?: string | undefined
}

function resolveButtonLabel(label: string, busy: boolean, busyLabel?: string): string {
  return busy ? (busyLabel ?? `${label}…`) : label
}

function buildNativeButtonStyle(
  variant: NativeButtonVariant,
  compact: boolean,
  fullWidth: boolean,
  colors: { readonly bg: string; readonly border: string },
) {
  const isPrimary = (variant === 'filled' || variant === 'danger') && !compact
  return [
    styles.button,
    isPrimary && styles.buttonPrimary,
    compact && styles.buttonCompact,
    fullWidth && styles.fullWidth,
    { backgroundColor: colors.bg, borderColor: colors.border },
  ]
}

export function NativeButton({
  label,
  onPress,
  variant = 'filled',
  disabled = false,
  busy = false,
  busyLabel,
  fullWidth = false,
  compact = false,
  accessibilityLabel,
  testID,
}: NativeButtonProps) {
  const { palette } = useNativeTheme()
  const isDisabled = disabled || busy
  const colors = resolveButtonColors(palette, variant, isDisabled)
  const displayLabel = resolveButtonLabel(label, busy, busyLabel)
  const buttonStyle = buildNativeButtonStyle(variant, compact, fullWidth, colors)
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel ?? displayLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled: isDisabled, busy }}
      disabled={isDisabled}
      onPress={onPress}
      style={({ pressed }) => [
        ...buttonStyle,
        pressed && !isDisabled ? styles.buttonPressed : undefined,
      ]}
      testID={testID}
    >
      {busy ? <ActivityIndicator color={colors.fg} size="small" /> : null}
      <Text style={[styles.buttonLabel, { color: colors.fg }]}>{displayLabel}</Text>
    </Pressable>
  )
}

export function FullWidthActions({ children }: { readonly children: ReactNode }) {
  return <View style={styles.fullWidthActions}>{children}</View>
}

export interface StatusBadgeProps {
  readonly label: string
  readonly tone?: NativeTone | undefined
  readonly testID?: string | undefined
}

const TONE_PREFIX: Record<NativeTone, string> = {
  neutral: '•',
  info: 'i',
  success: '✓',
  warning: '!',
  danger: '×',
}

/** Principle 4: status is symbol + label + tint, never color alone. */
export function StatusBadge({ label, tone = 'neutral', testID }: StatusBadgeProps) {
  const { palette } = useNativeTheme()
  const colors = resolveToneColors(palette, tone)
  return (
    <View
      style={[styles.badge, { backgroundColor: colors.bg, borderColor: colors.border }]}
      testID={testID}
    >
      <Text style={[styles.badgeSymbol, { color: colors.fg }]}>{TONE_PREFIX[tone]}</Text>
      <Text style={[styles.badgeLabel, { color: colors.fg }]}>{label}</Text>
    </View>
  )
}

export interface FactItem {
  readonly label: string
  readonly value: string
}

export function FactList({
  items,
  testID,
}: {
  readonly items: readonly FactItem[]
  readonly testID?: string | undefined
}) {
  const { palette } = useNativeTheme()
  return (
    <View style={styles.factList} testID={testID}>
      {items.map((item) => (
        <View key={item.label} style={[styles.factRow, { borderBottomColor: palette.border }]}>
          <NativeText variant="meta">{item.label}</NativeText>
          <NativeText variant="label">{item.value || '—'}</NativeText>
        </View>
      ))}
    </View>
  )
}

export interface NoticeProps {
  readonly title?: string | undefined
  readonly message?: string | undefined
  readonly tone?: NativeTone | undefined
  readonly actions?: ReactNode
  readonly children?: ReactNode
  readonly testID?: string | undefined
}

export function Notice({ title, message, tone = 'info', actions, children, testID }: NoticeProps) {
  const { palette } = useNativeTheme()
  const colors = resolveToneColors(palette, tone)
  return (
    <View
      accessibilityRole="alert"
      style={[styles.notice, { backgroundColor: colors.bg, borderColor: colors.border }]}
      testID={testID}
    >
      {title ? <Text style={[styles.noticeTitle, { color: colors.fg }]}>{title}</Text> : null}
      {message ? <NativeText variant="body">{message}</NativeText> : null}
      {children}
      {actions ? <View style={styles.noticeActions}>{actions}</View> : null}
    </View>
  )
}

export type OutcomeStatus = 'success' | 'error' | 'uncertain'

const OUTCOME_TONE: Record<OutcomeStatus, NativeTone> = {
  success: 'success',
  error: 'danger',
  uncertain: 'warning',
}

export function OutcomeNotice({
  status,
  title,
  message,
  actions,
  children,
  testID,
}: {
  readonly status: OutcomeStatus
  readonly title: string
  readonly message: string
  readonly actions?: ReactNode
  readonly children?: ReactNode
  readonly testID?: string | undefined
}) {
  return (
    <Notice
      actions={actions}
      message={message}
      testID={testID}
      title={title}
      tone={OUTCOME_TONE[status]}
    >
      {children}
    </Notice>
  )
}

export function SectionHeader({
  title,
  description,
  step,
}: {
  readonly title: string
  readonly description?: string | undefined
  readonly step?: number | undefined
}) {
  const { palette } = useNativeTheme()
  return (
    <View style={styles.sectionHeader}>
      <View style={styles.sectionTitleRow}>
        {step !== undefined ? (
          <View style={[styles.stepPill, { backgroundColor: palette.brand }]}>
            <Text style={[styles.stepPillText, { color: palette.brandContrast }]}>{step}</Text>
          </View>
        ) : null}
        <NativeText variant="heading">{title}</NativeText>
      </View>
      {description ? <NativeText variant="meta">{description}</NativeText> : null}
    </View>
  )
}

export interface WorkContextItem {
  readonly label: string
  readonly value: string
}

/** Compact handheld context strip showing active Branch/Plant, Environment, or User. */
export function WorkContextBar({
  items,
  action,
  testID,
}: {
  readonly items: readonly WorkContextItem[]
  readonly action?: { readonly label: string; readonly onPress: () => void } | undefined
  readonly testID?: string | undefined
}) {
  const { palette } = useNativeTheme()
  return (
    <View
      style={[
        styles.contextBar,
        { backgroundColor: palette.bgElevated, borderColor: palette.border },
      ]}
      testID={testID}
    >
      <View style={styles.contextItems}>
        {items.map((item) => (
          <View key={item.label} style={styles.contextItem}>
            <NativeText variant="meta">{item.label}</NativeText>
            <NativeText variant="label">{item.value || '—'}</NativeText>
          </View>
        ))}
      </View>
      {action ? (
        <NativeButton compact label={action.label} onPress={action.onPress} variant="text" />
      ) : null}
    </View>
  )
}

export interface FilterChipOption {
  readonly value: string
  readonly label: string
  readonly count?: number | undefined
}

export function FilterBar({
  options,
  value,
  onChange,
  testID,
}: {
  readonly options: readonly FilterChipOption[]
  readonly value: string
  readonly onChange: (value: string) => void
  readonly testID?: string | undefined
}) {
  const { palette } = useNativeTheme()
  return (
    <ScrollView
      contentContainerStyle={styles.filterBar}
      horizontal
      showsHorizontalScrollIndicator={false}
      testID={testID}
    >
      {options.map((opt) => {
        const selected = opt.value === value
        return (
          <Pressable
            key={opt.value}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            onPress={() => onChange(opt.value)}
            testID={testID ? `${testID}-${opt.value}` : undefined}
            style={[
              styles.filterChip,
              {
                backgroundColor: selected ? palette.brand : palette.bgSurface,
                borderColor: selected ? palette.brand : palette.borderStrong,
              },
            ]}
          >
            <Text
              style={[
                styles.filterChipLabel,
                { color: selected ? palette.brandContrast : palette.textPrimary },
              ]}
            >
              {opt.count !== undefined ? `${opt.label} (${opt.count})` : opt.label}
            </Text>
          </Pressable>
        )
      })}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  surface: {
    borderRadius: m.radiusXl,
    borderWidth: 1,
    padding: m.space4,
    gap: m.space3,
  },
  button: {
    minHeight: m.touchTargetMin,
    paddingHorizontal: m.space4,
    paddingVertical: m.space2,
    borderRadius: m.radiusLg,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: m.space2,
  },
  buttonPrimary: {
    minHeight: 52,
  },
  buttonCompact: {
    minHeight: m.touchTargetMin,
    paddingHorizontal: m.space3,
  },
  buttonPressed: {
    opacity: 0.82,
    transform: [{ scale: 0.98 }],
  },
  fullWidth: {
    width: '100%',
  },
  buttonLabel: {
    fontSize: m.fontMd,
    fontWeight: '600',
  },
  fullWidthActions: {
    gap: m.space3,
    width: '100%',
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: m.radiusBadge,
    borderWidth: 1,
    alignSelf: 'flex-start',
  },
  badgeSymbol: {
    fontSize: m.fontXs,
    fontWeight: '800',
  },
  badgeLabel: {
    fontSize: m.fontXs,
    fontWeight: '600',
  },
  factList: {
    gap: m.space2,
  },
  factRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: m.space3,
    paddingBottom: m.space2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  notice: {
    borderRadius: m.radiusLg,
    borderWidth: 1,
    padding: m.space3,
    gap: m.space2,
  },
  noticeTitle: {
    fontSize: m.fontMd,
    fontWeight: '700',
  },
  noticeActions: {
    marginTop: m.space2,
  },
  sectionHeader: {
    gap: m.space1,
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: m.space2,
  },
  stepPill: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepPillText: {
    fontSize: m.fontXs,
    fontWeight: '700',
  },
  contextBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: m.radiusLg,
    paddingHorizontal: m.space3,
    paddingVertical: m.space2,
    gap: m.space2,
  },
  contextItems: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: m.space4,
    flex: 1,
  },
  contextItem: {
    gap: 2,
  },
  filterBar: {
    flexDirection: 'row',
    gap: m.space2,
    paddingVertical: 2,
  },
  filterChip: {
    minHeight: m.touchTargetMin,
    paddingHorizontal: m.space3,
    borderRadius: m.radiusBadge,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  filterChipLabel: {
    fontSize: m.fontSm,
    fontWeight: '600',
  },
})
