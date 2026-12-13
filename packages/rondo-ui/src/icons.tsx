import { css, type Handle } from 'remix/component'

import { tokens } from './tokens.ts'

const spin = css({
  '@keyframes e1-spin': { to: { transform: 'rotate(360deg)' } },
  animation: 'e1-spin 0.9s linear infinite',
  '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
})

// Inline 16px stroke icons (Lucide-style paths), decorative unless given a label.

const paths = {
  check: 'M20 6 9 17l-5-5',
  checkCircle: 'M22 11.08V12a10 10 0 1 1-5.93-9.14M22 4 12 14.01l-3-3',
  xCircle: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM15 9l-6 6M9 9l6 6',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2',
  minusCircle: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM8 12h8',
  alert:
    'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0zM12 9v4M12 17h.01',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01',
  upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  external: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3',
  chevronRight: 'm9 18 6-6-6-6',
  chevronLeft: 'm15 18-6-6 6-6',
  chevronDown: 'm6 9 6 6 6-6',
  rotate: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
  copy: 'M20 9h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
  x: 'M18 6 6 18M6 6l12 12',
  send: 'M22 2 11 13M22 2l-7 20-4-9-9-4z',
  loader: 'M21 12a9 9 0 1 1-6.22-8.56',
  dot: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  play: 'M6 3l14 9-14 9V3z',
  layout: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zM3 9h18M9 21V9',
  code: 'm16 18 6-6-6-6M8 6l-6 6 6 6',
  panelLeft: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zM9 3v18',
  undo: 'M3 7v6h6M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13',
  redo: 'M21 7v6h-6M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3L21 13',
  plus: 'M12 5v14M5 12h14',
  arrowUp: 'm5 12 7-7 7 7M12 19V5',
  arrowDown: 'M12 5v14M19 12l-7 7-7-7',
  arrowLeft: 'm12 19-7-7 7-7M19 12H5',
  arrowRight: 'M5 12h14m-7-7 7 7-7 7',
  trash:
    'M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2M10 11v6M14 11v6',
  type: 'M4 7V4h16v3M9 20h6M12 4v16',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  calendar:
    'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
  toggleRight: 'M16 5H8a7 7 0 0 0 0 14h8a7 7 0 0 0 0-14zM19 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  rows: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zM3 12h18',
  columns: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zM12 3v18',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35',
  alignLeft: 'M21 6H3M15 12H3M17 18H3',
  hash: 'M4 9h16M4 15h16M10 3 8 21M16 3l-2 18',
  printer:
    'M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6z',
  mail: 'M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2zM22 6l-10 7L2 6',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  sparkles:
    'm12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3zM5 3v4M3 5h4M19 17v4M17 19h4',
  sliders: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  panelRight: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zM15 3v18',
  pencil: 'M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z',
  cloudUpload: 'M12 13v8M8 17l4-4 4 4M20.4 18.4A5 5 0 0 0 18 9h-1.3A8 8 0 1 0 4 16.3',
  star: 'm12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z',
  link: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  activity: 'M22 12h-4l-3 9L9 3l-3 9H2',
  flow: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6',
  database:
    'M12 8c4.97 0 9-1.34 9-3s-4.03-3-9-3-9 1.34-9 3 4.03 3 9 3zM21 12c0 1.66-4 3-9 3s-9-1.34-9-3M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42',
  moon: 'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z',
  lock: 'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM7 11V7a5 5 0 0 1 10 0v4',
  maximize:
    'M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3',
  minimize: 'M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7',
}

export type IconName = keyof typeof paths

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
        fill={name === 'dot' ? color : 'none'}
        stroke={color}
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        role={label ? 'img' : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
        focusable="false"
        mix={name === 'loader' ? spin : undefined}
      >
        <path d={paths[name]} />
      </svg>
    )
  }
}
