import { bannerLeaf } from './banner.ts'
import { progressLeaf } from './progress.ts'
import type { BlockInput, LeafBlock, LeafDef, LeafDefs, LeafKind } from './types.ts'

export const LEAF_DEFS: LeafDefs = {
  banner: bannerLeaf,
  progress: progressLeaf,
}

export const LEAF_KINDS = Object.keys(LEAF_DEFS) as readonly LeafKind[]

export function isLeafKind(kind: string): kind is LeafKind {
  return Object.hasOwn(LEAF_DEFS, kind)
}

export function isLeafBlock(block: { readonly kind: string }): block is LeafBlock {
  return isLeafKind(block.kind)
}

export function leafDefOf<K extends LeafKind>(kind: K): LeafDef<K> {
  return LEAF_DEFS[kind]
}

type LeafInputsFn = (block: LeafBlock) => readonly BlockInput[]

export function leafInputsOf(block: LeafBlock): readonly BlockInput[] {
  const fn = LEAF_DEFS[block.kind].inputs as LeafInputsFn
  return fn(block)
}

export type {
  BespokeKind,
  BlockInput,
  BlockOf,
  LeafBlock,
  LeafDef,
  LeafDefs,
  LeafField,
  LeafFieldControl,
  LeafFieldOption,
  LeafIcon,
  LeafKind,
  LeafViews,
  Projected,
} from './types.ts'
