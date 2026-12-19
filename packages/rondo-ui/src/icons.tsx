import { css, type Handle } from 'remix/component'

import { redwoodIcons } from './redwood-icons.ts'
import { tokens } from './tokens.ts'

const spin = css({
  '@keyframes e1-spin': { to: { transform: 'rotate(360deg)' } },
  animation: 'e1-spin 0.9s linear infinite',
  '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
})

// Redwood icons (Oracle, CC BY 4.0), drawn inline as filled 24px paths at 16px by default.
// Decorative unless given a label. Source SVGs: packages/rondo-ui/icons/redwood.

export type IconName = keyof typeof redwoodIcons

export interface IconProps {
  name: IconName
  size?: number | undefined
  color?: string | undefined
  label?: string | undefined
}

export interface RondoMarkProps {
  size?: number | undefined
  tone?: 'light' | 'dark' | 'mono' | undefined
  label?: string | undefined
}

const RONDO_RING_PATH = 'M 45 80 A 35 35 0 1 1 80 45 L 61 45 A 16 16 0 1 0 45 61 Z'
const RONDO_QUAD_PATH = 'M 90 55 A 35 35 0 0 1 55 90 L 55 71 A 16 16 0 0 0 71 55 Z'
const RONDO_TONES = {
  light: { ring: tokens['palette.neutral.190'], quad: tokens['palette.brand.120'] },
  dark: { ring: tokens['palette.neutral.0'], quad: tokens['palette.brand.80'] },
  mono: { ring: 'currentColor', quad: 'currentColor' },
} as const

const rondoRingPath = css({
  '@media (forced-colors: active)': { fill: 'CanvasText' },
})
const rondoQuadPath = css({
  '@media (forced-colors: active)': { fill: 'Highlight' },
})

/** Rondo Quadrant Shift brand mark (Balanced · Redwood Teal). */
export function RondoMark(handle: Handle<RondoMarkProps>) {
  return () => {
    const { size = 20, tone = 'light', label } = handle.props
    const palette = RONDO_TONES[tone]
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 100 100"
        fill="none"
        role={label ? 'img' : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
        focusable="false"
      >
        <path d={RONDO_RING_PATH} fill={palette.ring} mix={rondoRingPath} />
        <path d={RONDO_QUAD_PATH} fill={palette.quad} mix={rondoQuadPath} />
      </svg>
    )
  }
}

export function Icon(handle: Handle<IconProps>) {
  return () => {
    const { name, size = 16, color = 'currentColor', label } = handle.props
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill={color}
        role={label ? 'img' : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
        focusable="false"
        mix={name === 'loader' ? spin : undefined}
      >
        {redwoodIcons[name].paths.map((path) => (
          <path
            key={path.d}
            d={path.d}
            fill-rule={path.evenOdd ? 'evenodd' : undefined}
            clip-rule={path.evenOdd ? 'evenodd' : undefined}
          />
        ))}
      </svg>
    )
  }
}
