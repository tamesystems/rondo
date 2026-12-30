import type { EvalContext } from '../eval.ts'
import type { SpecSchemaNode } from '../spec-schema-dsl.ts'
import type { BindingExpr, StackBlock } from '../spec.ts'

/** One direct input reference declared by a pure leaf block; `visible` is emitted by the walker. */
export type BlockInput =
  | { readonly via: 'expr'; readonly expr: BindingExpr; readonly at: string }
  | { readonly via: 'state'; readonly path: string; readonly at: string }

export type Projected<V> =
  | { readonly status: 'ready'; readonly view: V }
  | { readonly status: 'unavailable'; readonly reason: string }

export type BlockOf<K extends StackBlock['kind']> = Extract<StackBlock, { readonly kind: K }>

/** Shared renderer views for every pure leaf block kind. */
export interface LeafViews {
  readonly progress: {
    readonly label: string
    readonly value: number
    readonly max: number
    readonly percent: number
    readonly summary: string
  }
  readonly banner: { readonly title: string | undefined; readonly message: string }
}

export type LeafKind = keyof LeafViews & StackBlock['kind']
export type BespokeKind = Exclude<StackBlock['kind'], LeafKind>
export type LeafBlock = Extract<StackBlock, { readonly kind: LeafKind }>

export type LeafIcon = 'info' | 'checkCircle' | 'alert' | 'xCircle'

export interface LeafFieldOption {
  readonly value: string
  readonly label: string
  readonly icon?: LeafIcon | undefined
}

export type LeafFieldControl =
  | { readonly type: 'select'; readonly options: readonly LeafFieldOption[] }
  | {
      readonly type: 'template'
      readonly multiline?: boolean | undefined
      readonly rows?: number | undefined
      readonly placeholder?: string | undefined
      readonly emptyAsUndefined?: boolean | undefined
    }

/** Plain data describing one Studio inspector field; Studio maps it to controls. */
export interface LeafField<K extends LeafKind> {
  readonly key: keyof BlockOf<K> & string
  readonly label: string
  readonly control: LeafFieldControl
}

export interface LeafDef<K extends LeafKind> {
  readonly kind: K
  readonly promptSpec: string
  /** Strict block-specific property schema consumed by the shared StackSpec schema source. */
  readonly schema: {
    readonly properties: Readonly<Record<string, SpecSchemaNode>>
    readonly required?: readonly string[] | undefined
  }
  readonly starter: (id: string) => BlockOf<K>
  readonly validate: (
    raw: Readonly<Record<string, unknown>>,
    path: string,
    errors: string[],
  ) => void
  readonly inputs: (block: BlockOf<K>) => readonly BlockInput[]
  readonly project: (block: BlockOf<K>, ctx: EvalContext) => Projected<LeafViews[K]>
  readonly fields: readonly LeafField<K>[]
}

export type LeafDefs = { readonly [K in LeafKind]: LeafDef<K> }
