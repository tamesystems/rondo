import type { IconName, Tone } from '@tamesystems/rondo-ui'

import type { BulkRowOutcome } from '../bulk-recovery.ts'
import type { StackDragTarget } from '../drag-candidates.ts'
import { evaluatePredicate, type EvalContext } from '../eval.ts'
import type { JdeLocalePreferences, StackTranslator } from '../i18n.ts'
import type {
  ApprovalPolicySpec,
  BindingExpr,
  FormFieldSpec,
  FormValidationRule,
  LiteralValue,
  StackAction,
  StackBlock,
  TableBulkActionSpec,
  TableColumnSpec,
} from '../spec.ts'
import type { StackSelection } from '../stack-patch.ts'

export type CanvasInlineRenameTarget =
  | {
      readonly kind: 'block'
      readonly cardId: string
      readonly blockId: string
      readonly field: 'title' | 'label'
    }
  | {
      readonly kind: 'action'
      readonly cardId: string
      readonly blockId: string
      readonly buttonId: string
    }
  | {
      readonly kind: 'field'
      readonly cardId: string
      readonly formId: string
      readonly fieldId: string
    }

export type CanvasDataScenario = 'sample' | 'sandbox' | 'empty' | 'dense' | 'error' | 'unknown'
export type CanvasGhostDiffStatus = 'added' | 'modified' | 'removed'

export interface StackCanvasEditor {
  readonly selection?: StackSelection | undefined
  readonly activeCardId?: string | undefined
  readonly activeDragId?: string | undefined
  readonly previewState?: Readonly<Record<string, unknown>> | undefined
  readonly previewScenario?: CanvasDataScenario | undefined
  readonly ghostDiff?: Readonly<Record<string, CanvasGhostDiffStatus>> | undefined
  readonly inlineRenameKey?: string | undefined
  readonly onSelectCard?: ((cardId: string) => void) | undefined
  readonly onSelectBlock?: ((cardId: string, blockId: string) => void) | undefined
  readonly onSelectField?: ((cardId: string, formId: string, fieldId: string) => void) | undefined
  readonly onSelectColumn?:
    | ((cardId: string, tableId: string, columnKey: string) => void)
    | undefined
  readonly onSelectAction?:
    | ((cardId: string, blockId: string, buttonId: string) => void)
    | undefined
  readonly onStartInlineRename?: ((key: string) => void) | undefined
  readonly onCommitInlineRename?:
    | ((target: CanvasInlineRenameTarget, nextValue: string) => void)
    | undefined
  readonly onCancelInlineRename?: (() => void) | undefined
  readonly onQuickAddField?: ((cardId: string, formId: string) => void) | undefined
  readonly onQuickAddButton?: ((cardId: string, blockId: string) => void) | undefined
  readonly onQuickAddColumn?: ((cardId: string, tableId: string) => void) | undefined
  readonly onQuickAddBlock?:
    | ((cardId: string, parentBlockId: string, pane?: 'left' | 'right', label?: string) => void)
    | undefined
  readonly onInsertBlockAt?: ((cardId: string, index: number) => void) | undefined
  readonly onMoveBlock?: ((cardId: string, blockId: string, direction: -1 | 1) => void) | undefined
  readonly onDuplicateBlock?: ((cardId: string, blockId: string) => void) | undefined
  readonly onDeleteBlock?: ((cardId: string, blockId: string) => void) | undefined
  readonly onDragPointerDown?:
    | ((target: StackDragTarget, event: PointerEvent, sourceEl: HTMLElement) => void)
    | undefined
  readonly onOpenMoveMenu?: ((target: StackDragTarget, anchor: HTMLElement) => void) | undefined
}

export interface BlockCallbacks {
  readonly busy: boolean
  readonly hasLoadError?: boolean | undefined
  /** True when these actions send a write to JD Edwards or a PLC tag; such buttons lead with a pencil. */
  readonly isWrite?: ((actions: readonly StackAction[]) => boolean) | undefined
  /** True when these actions would send a write the session refuses until a pending reconcile resolves. */
  readonly isWriteLocked?: ((actions: readonly StackAction[]) => boolean) | undefined
  /** The line shown with a form's buttons when one of them sends a confirmed write, e.g. `Writes F4111 · you confirm`. */
  readonly writeCue?: ((actions: readonly StackAction[]) => string | undefined) | undefined
  readonly cardId: string
  /** The form whose buttons a drawer pins in its footer; that form renders without its button row. */
  readonly footerFormId?: string | undefined
  /** True for the blocks of a card shown in a drawer. */
  readonly inDrawer?: boolean | undefined
  readonly specId?: string | undefined
  readonly approvals?: Readonly<Record<string, ApprovalPolicySpec>> | undefined
  readonly viewport?: 'desktop' | 'handheld' | 'hmi' | undefined
  readonly localePrefs?: JdeLocalePreferences | undefined
  readonly t?: StackTranslator | undefined
  readonly editor?: StackCanvasEditor | undefined
  readonly inspectMode?: boolean | undefined
  readonly onInspectTarget?: ((selection: StackSelection) => void) | undefined
  readonly fieldErrors?: Readonly<Record<string, string>> | undefined
  readonly formErrors?: readonly string[] | undefined
  readonly bulkOutcomes?: readonly BulkRowOutcome[] | undefined
  readonly editedTableRows?: Readonly<Record<string, readonly number[]>> | undefined
  readonly dirtyTablePaths?: readonly string[] | undefined
  readonly activeTabs?: Readonly<Record<string, string>> | undefined
  readonly onSelectTab?: ((blockId: string, tabKey: string) => void) | undefined
  readonly onSetState: (key: string, value: unknown) => void
  readonly onScan?: ((field: FormFieldSpec, rawText: string) => void) | undefined
  readonly onRevertTableEdits?: ((rowsPath: string) => void) | undefined
  readonly hasMoreRows?: ((rowsPath: string) => boolean) | undefined
  readonly onLoadMoreRows?: ((rowsPath: string) => void) | undefined
  readonly onLoadNativeAttachments?:
    | ((stateKey: string, structure: string, keyValues: readonly string[]) => void)
    | undefined
  readonly onAddNativeAttachmentNote?:
    | ((
        stateKey: string,
        structure: string,
        keyValues: readonly string[],
        text: string,
        draftKey?: string,
      ) => void)
    | undefined
  readonly onPreviewNativeAttachment?:
    | ((
        stateKey: string,
        structure: string,
        keyValues: readonly string[],
        sequence: number,
        fileName?: string,
      ) => void)
    | undefined
  readonly onClearAttachmentPreview?: ((stateKey: string) => void) | undefined
  readonly onSetFieldValue?: ((field: FormFieldSpec, value: unknown) => void) | undefined
  readonly onRunActions: (actions: readonly StackAction[], item?: Record<string, unknown>) => void
  readonly onRunFormActions?:
    | ((
        fields: readonly FormFieldSpec[],
        actions: readonly StackAction[],
        validations?: readonly FormValidationRule[],
      ) => void)
    | undefined
  readonly onRunBulkAction?:
    | ((
        bulk: TableBulkActionSpec,
        rows: readonly Readonly<Record<string, unknown>>[],
        onClear?: () => void,
      ) => void)
    | undefined
  readonly onUpdateTableCell?:
    | ((rowsPath: string, rowIndex: number, columnKey: string, value: unknown) => void)
    | undefined
  readonly onBulkUpdateTableCells?:
    | ((rowsPath: string, rowIndices: readonly number[], columnKey: string, value: unknown) => void)
    | undefined
  readonly onPasteTableCells?:
    | ((options: {
        readonly rowsPath: string
        readonly startRow: number
        readonly targetRows?: readonly number[] | undefined
        readonly columnKeys: readonly string[]
        readonly matrix: readonly (readonly string[])[]
        readonly allowAddRow: boolean
        readonly newRowTemplate?: Readonly<Record<string, LiteralValue>> | undefined
      }) => number)
    | undefined
  readonly onAddTableRow?:
    | ((rowsPath: string, template?: Readonly<Record<string, LiteralValue>>) => void)
    | undefined
  readonly onDeleteTableRow?: ((rowsPath: string, rowIndex: number) => void) | undefined
  readonly onLookupQuery?:
    | ((
        bindingKey: string,
        queryInput: string,
        query: string,
      ) => Promise<readonly Readonly<Record<string, unknown>>[]>)
    | undefined
  readonly onUploadAttachment?:
    | ((options: {
        readonly uploadBinding: string
        readonly refreshBinding: string
        readonly inputs: Readonly<Record<string, BindingExpr>>
        readonly targetStateKey: string
        readonly file: File
        readonly acceptedFileTypes?: readonly string[] | undefined
        readonly maxFileSizeMb?: number | undefined
      }) => void)
    | undefined
}

export const TONE_ICONS: Record<Tone, IconName> = {
  success: 'check',
  danger: 'x',
  warning: 'alert',
  neutral: 'minusCircle',
  info: 'info',
}

export function tr(callbacks: BlockCallbacks, key: string, fallback: string): string {
  return callbacks.t ? callbacks.t(key, fallback) : fallback
}

export function trOpt(
  callbacks: BlockCallbacks,
  key: string,
  fallback: string | undefined,
): string | undefined {
  if (fallback === undefined) {
    return undefined
  }
  return callbacks.t ? callbacks.t(key, fallback) : fallback
}

export function isVisible(
  block: { readonly visible?: StackBlock['visible'] },
  ctx: EvalContext,
): boolean {
  return block.visible === undefined ? true : evaluatePredicate(block.visible, ctx)
}

export { blockKindLabel } from '../block-labels.ts'

export const SAMPLE_COLUMN_MATCHERS: readonly (readonly [RegExp, readonly [string, string]])[] = [
  [/otot|total|amount|price|cost/, ['14,850.00', '8,420.50']],
  [/doco|order/, ['240118', '240145']],
  [/dcto|type/, ['SO', 'SO']],
  [/an8|customer|address/, ['424200', '518000']],
  [/mcu|branch|plant/, ['M30', 'S30']],
  [/lotn|lot\s*#|\blot\b/, ['LOT-4108', 'LOT-4109']],
  [/mmej|expir/, ['12/10/2026', '01/22/2027']],
  [/upmj|updated|date|trdj|drqj/, ['08/14/2026', '08/18/2026']],
  [/reason/, ['Credit override', 'Manager sign-off']],
  [/hold/, ['C1', 'M1']],
  [/\blots\b|_lots$/i, ['Open', 'Q']],
  [/status|state/, ['Open', 'Pending']],
  [/desc|name/, ['Steel Coil 48"', 'Galvanized Sheet']],
  [/item|litm|\bitm\b/, ['72101', '4201']],
  [/qty|quantity|uorg/, ['24', '12']],
  [/locn|location/, ['PRIMARY', 'DOCK-2']],
  [/\bid\b|^id$|_id$/, ['10042', '10043']],
]

export function sampleValuesForColumn(column: TableColumnSpec): readonly [string, string] {
  const tones = Object.keys(column.toneMap ?? {})
  if (tones.length > 0) {
    return [tones[0] ?? 'OK', tones[1] ?? tones[0] ?? 'OK']
  }
  const hint = `${column.key} ${column.label}`.toLowerCase()
  const matched = SAMPLE_COLUMN_MATCHERS.find(([pattern]) => pattern.test(hint))
  return matched ? matched[1] : ['Item A', 'Item B']
}

export function makePreviewRows(columns: readonly TableColumnSpec[]): Record<string, unknown>[] {
  const sampleOne: Record<string, unknown> = {}
  const sampleTwo: Record<string, unknown> = {}
  for (const col of columns) {
    const [first, second] = sampleValuesForColumn(col)
    sampleOne[col.key] = first
    sampleTwo[col.key] = second
  }
  return [sampleOne, sampleTwo]
}

export function makeDensePreviewRows(
  columns: readonly TableColumnSpec[],
  count = 25,
): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = []
  for (let i = 0; i < count; i += 1) {
    const row: Record<string, unknown> = {}
    for (const col of columns) {
      const [first, second] = sampleValuesForColumn(col)
      const base = i % 2 === 0 ? first : second
      if (/^\d+$/.test(base)) {
        row[col.key] = String(Number(base) + i)
      } else if (i >= 2 && /lot|doc|order|id/i.test(`${col.key} ${col.label}`)) {
        row[col.key] = `${base}-${i + 1}`
      } else {
        row[col.key] = base
      }
    }
    rows.push(row)
  }
  return rows
}
