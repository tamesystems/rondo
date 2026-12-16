import { css, on, ref, type RemixNode } from 'remix/component'

import { color, elevation, font, typeScale, zIndex } from '@tamesystems/rondo-ui'

import type { VisualStudioMoveCandidate } from './visual-studio-moves.ts'

export interface VisualStudioMoveMenuAnchor {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export interface VisualStudioMoveMenuOptions {
  readonly label: string
  readonly candidates: readonly VisualStudioMoveCandidate[]
  readonly anchor: VisualStudioMoveMenuAnchor
  readonly focusedCandidateId: string | undefined
  readonly focusPending: boolean
  readonly onChoose: (candidate: VisualStudioMoveCandidate) => void
  readonly onFocused: () => void
}

function clampMenuPosition(anchor: VisualStudioMoveMenuAnchor): { left: number; top: number } {
  if (typeof window === 'undefined') {
    return { left: anchor.left, top: anchor.top + anchor.height + 4 }
  }
  const maxLeft = Math.max(8, window.innerWidth - 248)
  const maxTop = Math.max(8, window.innerHeight - 240)
  return {
    left: Math.max(8, Math.min(anchor.left, maxLeft)),
    top: Math.max(8, Math.min(anchor.top + anchor.height + 4, maxTop)),
  }
}

export function renderVisualStudioMoveMenu(options: VisualStudioMoveMenuOptions): RemixNode {
  if (options.candidates.length === 0) {
    return null
  }
  const position = clampMenuPosition(options.anchor)
  return (
    <div
      role="menu"
      aria-label={options.label}
      data-visual-studio-move-menu="true"
      mix={[
        moveMenu,
        on('pointerdown', (event) => event.stopPropagation()),
        on('click', (event) => event.stopPropagation()),
      ]}
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
    >
      {options.candidates.map((candidate) => (
        <button
          key={candidate.id}
          type="button"
          role="menuitem"
          data-move-command={JSON.stringify(candidate.command)}
          data-move-candidate={candidate.id}
          aria-label={candidate.label}
          mix={[
            moveMenuItem,
            ref((node: HTMLButtonElement) => {
              if (
                options.focusPending &&
                options.focusedCandidateId === candidate.id &&
                node.ownerDocument.activeElement !== node
              ) {
                options.onFocused()
                queueMicrotask(() => node.focus())
              }
            }),
            on('click', (event) => {
              event.preventDefault()
              event.stopPropagation()
              options.onChoose(candidate)
            }),
          ]}
        >
          {candidate.label}
        </button>
      ))}
    </div>
  )
}

const moveMenu = css({
  position: 'fixed',
  zIndex: zIndex.popover,
  display: 'grid',
  gap: '2px',
  minWidth: '220px',
  maxWidth: '320px',
  maxHeight: '320px',
  overflowY: 'auto',
  padding: '4px',
  borderRadius: '8px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  boxShadow: elevation.lg,
  fontFamily: font.family,
  fontSize: typeScale.sm,
  color: color.text,
})

const moveMenuItem = css({
  appearance: 'none',
  margin: 0,
  padding: '7px 10px',
  borderRadius: '5px',
  border: 'none',
  background: 'transparent',
  color: color.text,
  fontFamily: 'inherit',
  fontSize: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
  '&:hover': { background: color.brandTint },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-2px' },
})
