import {
  STACK_BLOCK_KIND_LABELS,
  type StackBlock,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'
import type { IconName } from '@tamesystems/rondo-ui'

export type BlockCategory = 'Inputs & Actions' | 'Data & Visuals' | 'Layout & Helpers'

export const BLOCK_CATEGORIES: readonly BlockCategory[] = [
  'Inputs & Actions',
  'Data & Visuals',
  'Layout & Helpers',
]

export type BlockPreviewKind =
  | 'form'
  | 'actions'
  | 'fileUpload'
  | 'decisionBar'
  | 'table'
  | 'metrics'
  | 'progress'
  | 'chart'
  | 'facts'
  | 'attachments'
  | 'section'
  | 'split'
  | 'banner'
  | 'rawResponse'

export type BlockStarterReferenceKind = 'queryOrchestration' | 'approvalPolicy'

/** A declaration the starter block must reference; the picker supplies an existing one. */
export interface BlockStarterReference {
  /** Block property that receives the referenced declaration id. */
  readonly field: string
  readonly kind: BlockStarterReferenceKind
  /** Plain-language guidance shown when the stack has no matching declaration yet. */
  readonly missingReason: string
}

interface BlockCatalogBase {
  readonly label: string
  readonly shortLabel?: string | undefined
  readonly icon: IconName
  readonly category: BlockCategory
  readonly description: string
  readonly preview: BlockPreviewKind
  readonly starterReferences?: readonly BlockStarterReference[] | undefined
}

export type BlockCatalogEntry =
  | (BlockCatalogBase & { readonly picker: true; readonly hiddenReason?: never })
  | (BlockCatalogBase & { readonly picker?: never; readonly hiddenReason: string })

export const BLOCK_CATALOG: { readonly [K in StackBlock['kind']]: BlockCatalogEntry } = {
  form: {
    label: STACK_BLOCK_KIND_LABELS.form,
    icon: 'pencil',
    category: 'Inputs & Actions',
    description: 'Inputs, dropdowns, dates, and action buttons',
    preview: 'form',
    picker: true,
  },
  actions: {
    label: STACK_BLOCK_KIND_LABELS.actions,
    shortLabel: 'Actions',
    icon: 'play',
    category: 'Inputs & Actions',
    description: 'Row of buttons for JD Edwards calls or navigation',
    preview: 'actions',
    picker: true,
  },
  fileUpload: {
    label: STACK_BLOCK_KIND_LABELS.fileUpload,
    shortLabel: 'Upload',
    icon: 'upload',
    category: 'Inputs & Actions',
    description: 'Load CSV or Excel spreadsheet rows into a table for review or batch run',
    preview: 'fileUpload',
    picker: true,
  },
  decisionBar: {
    label: STACK_BLOCK_KIND_LABELS.decisionBar,
    shortLabel: 'Approval',
    icon: 'check',
    category: 'Inputs & Actions',
    description: 'Tiered role-gated Approve / Reject bar with SLA countdown and audit notes',
    preview: 'decisionBar',
    picker: true,
    starterReferences: [
      {
        field: 'policyId',
        kind: 'approvalPolicy',
        missingReason: 'Add an approval policy first, then insert this block.',
      },
    ],
  },
  table: {
    label: STACK_BLOCK_KIND_LABELS.table,
    icon: 'rows',
    category: 'Data & Visuals',
    description: 'Sortable rows, filter pills, status badges, and row actions',
    preview: 'table',
    picker: true,
  },
  metrics: {
    label: STACK_BLOCK_KIND_LABELS.metrics,
    icon: 'hash',
    category: 'Data & Visuals',
    description: 'KPI totals, counts, and averages computed from a table',
    preview: 'metrics',
    picker: true,
  },
  progress: {
    label: STACK_BLOCK_KIND_LABELS.progress,
    icon: 'activity',
    category: 'Data & Visuals',
    description: 'Show a current count against a total with a progress bar',
    preview: 'progress',
    picker: true,
  },
  chart: {
    label: STACK_BLOCK_KIND_LABELS.chart,
    shortLabel: 'Chart',
    icon: 'activity',
    category: 'Data & Visuals',
    description: 'Bar chart summarizing counts or totals from a table',
    preview: 'chart',
    picker: true,
  },
  facts: {
    label: STACK_BLOCK_KIND_LABELS.facts,
    icon: 'list',
    category: 'Data & Visuals',
    description: 'Key-value detail grid for one selected record',
    preview: 'facts',
    picker: true,
  },
  attachments: {
    label: STACK_BLOCK_KIND_LABELS.attachments,
    icon: 'link',
    category: 'Data & Visuals',
    description: 'View and add JD Edwards Media Object notes and links',
    preview: 'attachments',
    picker: true,
    starterReferences: [
      {
        field: 'binding',
        kind: 'queryOrchestration',
        missingReason: 'Add a read-only service first, then insert this block.',
      },
    ],
  },
  section: {
    label: STACK_BLOCK_KIND_LABELS.section,
    icon: 'layout',
    category: 'Layout & Helpers',
    description: 'Group related blocks under a numbered step or heading',
    preview: 'section',
    picker: true,
  },
  split: {
    label: STACK_BLOCK_KIND_LABELS.split,
    icon: 'columns',
    category: 'Layout & Helpers',
    description: 'Main list on the left with a sticky detail pane on the right',
    preview: 'split',
    picker: true,
  },
  tabs: {
    label: STACK_BLOCK_KIND_LABELS.tabs,
    icon: 'layout',
    category: 'Layout & Helpers',
    description: 'Organize related blocks into switchable tabs',
    preview: 'split',
    picker: true,
  },
  banner: {
    label: STACK_BLOCK_KIND_LABELS.banner,
    icon: 'info',
    category: 'Layout & Helpers',
    description: 'Info, warning, or confirmation callout for operators',
    preview: 'banner',
    picker: true,
  },
  rawResponse: {
    label: STACK_BLOCK_KIND_LABELS.rawResponse,
    shortLabel: 'Reply',
    icon: 'code',
    category: 'Layout & Helpers',
    description: 'Expandable JD Edwards reply for troubleshooting',
    preview: 'rawResponse',
    picker: true,
  },
}

export interface BlockPickerOption {
  readonly kind: StackBlock['kind']
  readonly label: string
  readonly category: BlockCategory
  readonly icon: IconName
  readonly description: string
}

export interface BlockStarterReferenceOption {
  readonly value: string
  readonly label: string
}

export interface BlockStarterReferenceChoice {
  readonly field: string
  readonly label: string
  readonly options: readonly BlockStarterReferenceOption[]
}

export type BlockStarterAvailability =
  | { readonly available: true; readonly choices: readonly BlockStarterReferenceChoice[] }
  | { readonly available: false; readonly reason: string }

const STARTER_REFERENCE_LABELS: Readonly<Record<BlockStarterReferenceKind, string>> = {
  queryOrchestration: 'Read-only service',
  approvalPolicy: 'Approval policy',
}

const STARTER_REFERENCE_RESOLVERS: {
  readonly [K in BlockStarterReferenceKind]: (
    spec: StackSpec,
  ) => readonly BlockStarterReferenceOption[]
} = {
  queryOrchestration: (spec) =>
    Object.entries(spec.orchestrations)
      .filter(([, binding]) => binding.mode === 'query')
      .map(([key, binding]) => ({ value: key, label: `${binding.label} (${key})` })),
  approvalPolicy: (spec) =>
    Object.entries(spec.approvals ?? {}).map(([key, policy]) => ({
      value: key,
      label: `${policy.label} (${key})`,
    })),
}

/** Resolves the existing declarations a starter block needs, or explains what is missing. */
export function blockStarterAvailability(
  kind: StackBlock['kind'],
  spec: StackSpec,
): BlockStarterAvailability {
  const references = BLOCK_CATALOG[kind].starterReferences ?? []
  const choices: BlockStarterReferenceChoice[] = []
  for (const reference of references) {
    const options = STARTER_REFERENCE_RESOLVERS[reference.kind](spec)
    if (options.length === 0) {
      return { available: false, reason: reference.missingReason }
    }
    choices.push({
      field: reference.field,
      label: STARTER_REFERENCE_LABELS[reference.kind],
      options,
    })
  }
  return { available: true, choices }
}

function toPickerOption(kind: StackBlock['kind']): BlockPickerOption | undefined {
  const entry = BLOCK_CATALOG[kind]
  if (entry.picker !== true) {
    return undefined
  }
  return {
    kind,
    label: entry.label,
    category: entry.category,
    icon: entry.icon,
    description: entry.description,
  }
}

export const BLOCK_PICKER_OPTIONS: readonly BlockPickerOption[] = (
  Object.keys(BLOCK_CATALOG) as StackBlock['kind'][]
)
  .map(toPickerOption)
  .filter((option): option is BlockPickerOption => option !== undefined)

export function blockCatalogLabel(
  kind: StackBlock['kind'],
  variant: 'label' | 'short' = 'label',
): string {
  const entry = BLOCK_CATALOG[kind]
  return variant === 'short' && entry.shortLabel !== undefined ? entry.shortLabel : entry.label
}

export interface BlockLabelOptions {
  readonly counts?: boolean | undefined
  readonly short?: boolean | undefined
}

function blockTitleText(block: StackBlock): string | undefined {
  if ('title' in block && typeof block.title === 'string' && block.title.trim() !== '') {
    return block.title
  }
  if (block.kind === 'rawResponse' && block.label.trim() !== '') {
    return block.label
  }
  return undefined
}

const SPLIT_RATIO_LABELS = { equal: 'equal', wideLeft: 'wide left', wideRight: 'wide right' }

function blockCountSuffix(block: StackBlock, label: string, counts: boolean): string {
  if (block.kind === 'tabs') {
    return `${label} (${block.tabs.length})`
  }
  if (!counts) {
    return label
  }
  if (block.kind === 'split') {
    return `${label} · ${SPLIT_RATIO_LABELS[block.ratio ?? 'equal']}`
  }
  if (block.kind === 'form') {
    return `${label} (${block.fields.length})`
  }
  if (block.kind === 'actions') {
    return `${label} (${block.buttons.length})`
  }
  return label
}

/** Formats a block for Studio outline, palette, inspector, and summary consumers from the catalog. */
export function blockLabel(block: StackBlock, options: BlockLabelOptions = {}): string {
  const label = blockCatalogLabel(block.kind, options.short === true ? 'short' : 'label')
  const titled = blockTitleText(block)
  if (titled !== undefined) {
    return titled
  }
  return blockCountSuffix(block, label, options.counts === true)
}
