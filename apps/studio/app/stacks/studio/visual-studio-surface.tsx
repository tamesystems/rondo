import type { RemixNode } from 'remix/component'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  StackRenderer,
  type StackCanvasEditor,
  type StackEffectMode,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

export interface VisualStudioCanvasSurfaceOptions {
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly effectMode: StackEffectMode
  readonly viewport: 'desktop' | 'handheld' | 'hmi'
  readonly editor: StackCanvasEditor
}

/** Shared canvas and off-screen probe surface so candidates render the same picture. */
export function renderVisualStudioCanvasSurface(
  options: VisualStudioCanvasSurfaceOptions,
): RemixNode {
  return (
    <StackRenderer
      spec={options.spec}
      enterpriseOne={options.enterpriseOne}
      effectMode={options.effectMode}
      viewport={options.viewport}
      editor={options.editor}
    />
  )
}
