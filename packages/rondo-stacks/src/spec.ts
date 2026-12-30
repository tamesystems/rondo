// Declarative StackSpec v1: data-only app definitions rendered strictly through `@tamesystems/rondo-ui`.
// Stacks never depend on runtime discovery (`/discover.ais`); every orchestration binding is
// explicit in the spec so stacks stay portable, inspectable, and preflight-checkable.

import {
  isMutationConfirmationEvidence,
  type JdeMutationConfirmationEvidence,
} from '@tamesystems/jde-wire'
import type { RfidBatchFieldSpec, ScaleWeightFieldSpec } from './peripherals.ts'
import {
  checkRequiredString,
  isNonEmptyStringArray,
  isNonNegativeInt,
  isRecord,
} from './spec-checks.ts'
import { LEAF_DEFS, isLeafKind, type BespokeKind } from './leaves/index.ts'
import {
  validateActionButtonShape,
  validateStackActionsShape,
  validateStackBlockShape,
  validateStackSpecShape,
} from './spec-schema-source.ts'

export type OrchestrationMode = 'query' | 'mutation'
export type OrchestrationInputFormat = 'inputs' | 'generic' | 'repeating'

export interface DeclaredOrchestrationInput {
  readonly name: string
  readonly type?: string | undefined
  readonly required?: boolean | undefined
}

export interface DeclaredOrchestrationOutput {
  readonly name: string
  readonly type?: string | undefined
}

export type DataServiceOperator =
  | 'EQUAL'
  | 'NOT_EQUAL'
  | 'GREATER'
  | 'LESS'
  | 'STR_CONTAIN'
  | 'CONTAINS'
  | 'LIST'

export interface DataServiceConditionSpec {
  readonly field: string
  readonly operator: DataServiceOperator
  readonly valueInput: string
  /** Optional fallback literal value used when the runtime input is omitted. */
  readonly defaultValue?: string | undefined
}

export interface DataServiceOrderBySpec {
  readonly field: string
  readonly direction: 'ASC' | 'DESC'
}

/** Optional direct AIS v2 Data Service (`/dataservice.ais`, `v2`) read-only table/view query config. */
export interface DataServiceQuerySpec {
  readonly targetName: string
  readonly targetType: 'table' | 'view'
  readonly maxPageSize?: number | undefined
  readonly returnControlIDs?: string | undefined
  readonly matchType?: 'MATCH_ALL' | 'MATCH_ANY' | undefined
  readonly queryConditions?: readonly DataServiceConditionSpec[] | undefined
  readonly orderBy?: readonly DataServiceOrderBySpec[] | undefined
}

/** Field expectation evaluated by the unified `compare` engine (`freshnessCheck` & `reconcileBinding.match`). */
export interface CompareFieldExpectation {
  /** Field name on the live JD Edwards row to verify. */
  readonly field: string
  /** Optional field name on the staged or attempted row (defaults to `field`). */
  readonly stagedField?: string | undefined
  /** Comparison mode: `'eq'`, `'lte'`, `'gte'`, `'delta'` (`fresh - baseline == staged`), or `'decreasedBy'` (`baseline - fresh == staged`). */
  readonly mode?: 'eq' | 'lte' | 'gte' | 'delta' | 'decreasedBy' | undefined
  /** Optional numeric tolerance for decimal comparisons (defaults to `0`). */
  readonly tolerance?: number | undefined
}

/** Read-back matching rules comparing frozen attempted inputs (+ optional baseline) against live JDE rows. */
export interface ReconcileMatchSpec {
  /** Composite identity fields preserving leading zeros (e.g. `['orderNumber', 'lineNumber']`). */
  readonly keys: readonly string[]
  /** Optional field expectations checked on matched live rows. */
  readonly expect?: readonly CompareFieldExpectation[] | undefined
  /** Optional key inside frozen `resolvedInputs` holding attempted detail rows. */
  readonly attemptedRowsKey?: string | undefined
}

/** Read-only query binding run when an operator taps "Check JDE" after an unconfirmed mutation. */
export interface ReconcileBindingSpec {
  /** Key in `spec.orchestrations` for a read-only (`mode: 'query'`) verification service. */
  readonly bindingKey: string
  /** Optional input expressions evaluated against current session state for the verification query. */
  readonly inputs?: Readonly<Record<string, BindingExpr>> | undefined
  /** Optional template formatting live JDE evidence (supports `{{state.*}}` and `{{item.*}}` tokens). */
  readonly summaryTemplate?: string | undefined
  /** Optional state key where the fetched reconciliation reply/rows should be stored for display. */
  readonly targetStateKey?: string | undefined
  /** Optional state path whose rows are frozen as pre-write baseline before dispatching the mutation. */
  readonly baselineRowsPath?: string | undefined
  /** Optional bounded read-back comparison rules producing `confirmed | absent | ambiguous` evidence. */
  readonly match?: ReconcileMatchSpec | undefined
}

/** Direct zero-orchestration AIS Form Service binding (`/jderest/v2/formservice`). */
export interface FormServiceBindingSpec {
  /** EnterpriseOne application + form ID (e.g. `P4113_W4113A`). */
  readonly formName: string
  /** Optional EnterpriseOne application version (e.g. `ZJDE0001`). */
  readonly version?: string | undefined
  /** AIS Form Service action: `'R'` (Read), `'C'` (Create), `'U'` (Update), `'D'` (Delete). */
  readonly formServiceAction: 'R' | 'C' | 'U' | 'D'
  /** Maps Stack input names -> JDE form control IDs (e.g. `{ Item: '18', Qty: '26' }`). */
  readonly controlMap?: Readonly<Record<string, string>> | undefined
  /** Optional JDE OK/Find button control ID pressed after populating controls (e.g. `'12'`). */
  readonly submitControlId?: string | undefined
  /** Pipe-delimited JDE control IDs to return for lean payloads (e.g. `'1[19,20,21]'`). */
  readonly returnControlIDs?: string | undefined
  readonly maxPageSize?: number | undefined
}

/** Read-only AIS Form Service binding allowed on `QueryBinding` (`formServiceAction: 'R'` only; `submitControlId` / `DoAction` forbidden). */
export interface QueryFormServiceBindingSpec extends Omit<
  FormServiceBindingSpec,
  'formServiceAction' | 'submitControlId'
> {
  readonly formServiceAction: 'R'
  readonly submitControlId?: never
}

/** Opt-in scoped offline read snapshot policy on read-only query bindings and resources (Wave 2.4). */
export interface OfflineCacheSpec {
  /** Freshness window in seconds; older snapshots still render offline but display a stale badge. */
  readonly ttlSeconds: number
  /** Optional UTF-8 byte cap for a stored snapshot blob (defaults to `512_000`). */
  readonly maxBytes?: number | undefined
}

/** Optional EnterpriseOne program and tables touched by an orchestration binding. */
export interface BindingTouchesSpec {
  /** Primary EnterpriseOne program or UBE ID (e.g. `P4210`, `P01012`). */
  readonly program?: string | undefined
  /** EnterpriseOne tables or views read by this binding (e.g. `['F4201']`). */
  readonly reads?: readonly string[] | undefined
  /** EnterpriseOne tables written by this binding (e.g. `['F4211']`). */
  readonly writes?: readonly string[] | undefined
}

/** Shared fields across `QueryBinding` and `MutationBinding`. */
export interface OrchestrationBindingBase {
  readonly name: string
  readonly label: string
  readonly inputFormat: OrchestrationInputFormat
  /** Optional EnterpriseOne program and table lineage shown in confirmation and recovery copy. */
  readonly touches?: BindingTouchesSpec | undefined
  /** Optional input schema captured from `/discover.ais` or declared for auto-mapping. */
  readonly declaredInputs?: readonly DeclaredOrchestrationInput[] | undefined
  /** Optional output schema captured from `/discover.ais`. */
  readonly declaredOutputs?: readonly DeclaredOrchestrationOutput[] | undefined
  /** True when `/discover.ais` reports Continue on Error steps inside this orchestration. */
  readonly containsContinueOnError?: boolean | undefined
  /** File-transfer flags captured from `/discover.ais`. */
  readonly fileInputs?: boolean | undefined
  readonly fileInputsRequired?: boolean | undefined
  readonly fileOutputs?: boolean | undefined
  /** Optional dot-path inside the AIS JSON reply to extract (e.g. a data-browse rowset). */
  readonly resultPath?: string | undefined
  /** Optional repeating detail grid name for `inputFormat: 'repeating'` (defaults to `GridData`). */
  readonly detailName?: string | undefined
  /** Optional maximum repeating detail rows allowed per dispatch (checked before sending). */
  readonly maxRepeatingRows?: number | undefined
  /** Optional maximum serialized UTF-8 payload byte size allowed per dispatch (e.g. `16384`). */
  readonly maxPayloadBytes?: number | undefined
  readonly confirmTitle?: string | undefined
  readonly confirmMessage?: string | undefined
  readonly confirmActionLabel?: string | undefined
}

/** Read-only orchestration, Data Service, or Form Service (`'R'` only) binding. */
export interface QueryBinding extends OrchestrationBindingBase {
  readonly mode: 'query'
  /** Optional direct AIS Data Service read-only table/view query (zero-CNC prototyping). */
  readonly dataService?: DataServiceQuerySpec | undefined
  /** Optional direct AIS Form Service read-only binding (`formServiceAction: 'R'` only). */
  readonly formService?: QueryFormServiceBindingSpec | undefined
  /** Optional scoped offline read snapshot caching (`mode: 'query'` bindings only). */
  readonly cacheOffline?: OfflineCacheSpec | undefined
  readonly reconcileBinding?: undefined
  readonly offlineQueueable?: undefined
}

/** State-changing orchestration or Form Service (`'R' | 'C' | 'U' | 'D'`) binding. */
export interface MutationBinding extends OrchestrationBindingBase {
  readonly mode: 'mutation'
  /** Raw acknowledgement criteria and optional mandatory verification before checkpoint release. */
  readonly confirmationEvidence?: JdeMutationConfirmationEvidence | undefined
  /** Optional direct AIS Form Service binding (zero-orchestration JDE form execution). */
  readonly formService?: FormServiceBindingSpec | undefined
  /** Optional read-only verification query used to reconcile uncertain (`OutcomeUnknownError`) mutations. */
  readonly reconcileBinding?: ReconcileBindingSpec | undefined
  /** Explicit opt-in allowing offline FIFO store-and-forward queuing when connectivity drops. */
  readonly offlineQueueable?: boolean | undefined
  readonly dataService?: undefined
  readonly cacheOffline?: undefined
}

export type OrchestrationBinding = QueryBinding | MutationBinding

export type LiteralValue = string | number | boolean | null

export interface TodayExprSpec {
  readonly offsetDays?: number | undefined
  readonly format?: 'iso' | 'jdeJulian' | undefined
}

export type UserBindingField =
  | 'userId'
  | 'userName'
  | 'environment'
  | 'role'
  | 'addressNumber'
  | 'locale'
  | 'dateFormat'
  | 'decimalFormat'
  | 'timeZone'
  | 'servicePack'
  | 'branchPlant'

export type BindingExpr =
  | LiteralValue
  | { readonly $state: string }
  | { readonly $user: UserBindingField }
  | { readonly $item: string }
  | { readonly $template: string }
  | {
      readonly $count:
        | string
        | { readonly from: string; readonly where?: PredicateExpr | undefined }
    }
  | {
      readonly $sum: {
        readonly from: string
        readonly field: string
        readonly where?: PredicateExpr | undefined
      }
    }
  | {
      readonly $find: {
        readonly from: string
        readonly where: PredicateExpr
        readonly field?: string | undefined
      }
    }
  | {
      readonly $math: {
        readonly op: 'add' | 'sub' | 'mul' | 'div'
        readonly left: BindingExpr
        readonly right: BindingExpr
      }
    }
  | { readonly $derived: string }
  | { readonly $today: TodayExprSpec }
  | { readonly $tag: string }
  | { readonly $tagQuality: string }
  | { readonly $step: string }
  | {
      readonly $cond: PredicateExpr
      readonly whenTrue: BindingExpr
      readonly whenFalse: BindingExpr
    }

export type PredicateExpr =
  | {
      readonly op:
        | 'eq'
        | 'ne'
        | 'gt'
        | 'gte'
        | 'lt'
        | 'lte'
        | 'contains'
        | 'startsWith'
        | 'endsWith'
      readonly left: BindingExpr
      readonly right: BindingExpr
    }
  | { readonly op: 'in'; readonly value: BindingExpr; readonly list: readonly LiteralValue[] }
  | { readonly op: 'empty' | 'nonEmpty'; readonly value: BindingExpr }
  | { readonly op: 'some' | 'every'; readonly from: string; readonly where: PredicateExpr }
  | { readonly op: 'hasRole'; readonly role: string }
  | { readonly op: 'hasEntitlement'; readonly entitlement: string }
  | { readonly op: 'tagGood'; readonly tag: string }
  | { readonly op: 'and' | 'or'; readonly clauses: readonly PredicateExpr[] }
  | { readonly op: 'not'; readonly clause: PredicateExpr }

export interface StackScript {
  readonly label: string
  readonly description?: string | undefined
  /** Must be true before a script can invoke any `mode: 'mutation'` orchestration binding. */
  readonly mutates?: boolean | undefined
  readonly confirmTitle?: string | undefined
  readonly confirmMessage?: string | undefined
  readonly confirmActionLabel?: string | undefined
  readonly code: string
}

export type StackAction =
  | { readonly type: 'setState'; readonly key: string; readonly value: BindingExpr }
  | {
      readonly type: 'navigate'
      readonly cardId: string
      readonly presentation?: 'card' | 'drawer' | undefined
    }
  | { readonly type: 'closeDrawer' }
  | {
      readonly type: 'callOrchestration'
      readonly binding: string
      readonly inputs: Readonly<Record<string, BindingExpr>>
      /** Optional zero-orchestration native AIS Media Object (`F00165`) structure & key bindings. */
      readonly mediaObject?:
        | {
            readonly structure: string
            readonly keyInputs: readonly BindingExpr[]
          }
        | undefined
      /** Inline document preview mode for desktop PDFs/images (`list` = links only, `inline`/`split` = embedded viewer). */
      readonly preview?: 'list' | 'inline' | 'split' | undefined
      /** When true, automatically loads Media Object notes and attachment lists whenever keys change. */
      readonly autoLoad?: boolean | undefined
      /** State path holding detail rows for `inputFormat: 'repeating'` bindings. */
      readonly repeatingRowsPath?: string | undefined
      /** Explicit approval decision intent (`'approve' | 'reject'`) for shared approval/reject bindings. */
      readonly approvalDecision?: 'approve' | 'reject' | undefined
      /** Per-row input bindings evaluated with `$item` for `inputFormat: 'repeating'` bindings. */
      readonly repeatingInputs?: Readonly<Record<string, BindingExpr>> | undefined
      /** Optional maximum repeating detail rows allowed before dispatch. */
      readonly maxRows?: number | undefined
      /** Optional maximum serialized UTF-8 payload byte size (e.g. `16384`) checked before dispatch. */
      readonly maxBytes?: number | undefined
      readonly targetStateKey?: string | undefined
      readonly confirm?: boolean | undefined
      readonly onSuccess?: readonly StackAction[] | undefined
      /** Actions executed on a known definitive failure (never runs on uncertain/unknown writes). */
      readonly onFailure?: readonly StackAction[] | undefined
    }
  | {
      readonly type: 'runScript'
      readonly scriptId: string
      readonly confirm?: boolean | undefined
    }
  | {
      readonly type: 'openE1App'
      readonly appId: string
      readonly formId: string
      readonly version?: string | undefined
      readonly params?: Readonly<Record<string, BindingExpr>> | undefined
      readonly mode?: number | undefined
      readonly queryId?: string | undefined
      readonly personalFormId?: string | undefined
      readonly adhocQueryJSON?: string | Readonly<Record<string, unknown>> | undefined
      readonly watchlistId?: string | undefined
    }
  | {
      readonly type: 'openE1Ube'
      readonly ubeId: string
      readonly version?: string | undefined
      readonly launchAction?: string | undefined
      readonly promptPO?: string | undefined
      readonly syncRecent?: boolean | undefined
    }
  | { readonly type: 'openFastPath'; readonly command: string }
  | { readonly type: 'openMessageCenter' }
  | {
      readonly type: 'sendE1Email'
      readonly formTitle: BindingExpr
      readonly parameterizedURL: BindingExpr
      readonly recipients?: BindingExpr | undefined
      readonly showParameterizedURL?: boolean | undefined
      readonly mailtoInNewWindow?: boolean | undefined
    }
  | {
      readonly type: 'sendE1MeetingInvite'
      readonly formTitle: BindingExpr
      readonly parameterizedURL: BindingExpr
      readonly recipients?: BindingExpr | undefined
      readonly showParameterizedURL?: boolean | undefined
      readonly useThunderbird?: boolean | undefined
    }
  | {
      readonly type: 'printLabel'
      readonly label: string
      readonly format: 'zpl' | 'jdeReport'
      /** Zebra ZPL template string (supports sanitized `{{state.*}}`, `{{item.*}}`, `{{user.*}}`). */
      readonly zplTemplate?: string | undefined
      /** Optional Zebra printer target (e.g. `tcp://192.168.1.50:9100` or `bt://ZEBRA-ZQ620`). */
      readonly printerEndpoint?: BindingExpr | undefined
      /** Optional label copies expression (clamped 1..50). */
      readonly copies?: BindingExpr | undefined
      /** Optional JDE orchestration binding key for BI Publisher / Report Interconnect printing. */
      readonly binding?: string | undefined
      readonly inputs?: Readonly<Record<string, BindingExpr>> | undefined
      readonly confirm?: boolean | undefined
    }
  | {
      readonly type: 'runUbe'
      readonly reportName: string
      readonly reportVersion: string
      readonly label?: string | undefined
      readonly targetStateKey?: string | undefined
      readonly downloadPdf?: boolean | undefined
      /** Optional Classic Page chunked base64 PDF orchestration fallback when JSON proxy rejects binary. */
      readonly chunkedPdfOrchestration?: string | undefined
      readonly confirm?: boolean | undefined
    }
  | {
      readonly type: 'writeTag'
      readonly tag: string
      readonly value: BindingExpr
      readonly confirm?: boolean | undefined
    }
  | {
      readonly type: 'runTransaction'
      readonly transactionId: string
      readonly confirm?: boolean | undefined
      readonly onSuccess?: readonly StackAction[] | undefined
      /** Actions executed on a known definitive failure (never runs on uncertain/unknown writes). */
      readonly onFailure?: readonly StackAction[] | undefined
    }
  | {
      readonly type: 'collection'
      readonly op: 'append' | 'upsert' | 'patch' | 'remove' | 'clear'
      /** Target array state key (e.g. `'stagedLines'`). */
      readonly target: string
      /** Composite identity fields matching existing rows (e.g. `['item', 'location', 'lot']`). */
      readonly identity?: readonly string[] | undefined
      /** Row field values evaluated against the current `EvalContext`. */
      readonly values?: Readonly<Record<string, BindingExpr>> | undefined
      /** Optional numeric fields summed with decimal-safe math when merging duplicates. */
      readonly mergeSumKeys?: readonly string[] | undefined
      /** Behavior when an `append`/`upsert` matches an existing row by `identity`. */
      readonly onDuplicate?: 'reject' | 'merge' | undefined
      /** Optional predicate selecting rows for `patch` or `remove` (`$item` = candidate row). */
      readonly where?: PredicateExpr | undefined
      /** Optional maximum row count enforced on `append` / `upsert`. */
      readonly max?: number | undefined
      /** Optional message shown when rejected by `onDuplicate: 'reject'`. */
      readonly duplicateMessage?: BindingExpr | undefined
    }
  | {
      readonly type: 'scanMatch'
      readonly value?: BindingExpr | undefined
      readonly rowsPath: string
      readonly keys: readonly string[]
      readonly packTablePath?: string | undefined
      readonly packBarcodeKey?: string | undefined
      readonly packItemKey?: string | undefined
      readonly packQtyKey?: string | undefined
      readonly where?: PredicateExpr | undefined
      readonly pick?: 'first' | 'unique' | undefined
      readonly targetStateKey?: string | undefined
      readonly quantityStateKey?: string | undefined
      readonly quantityFrom?: string | undefined
      readonly onMatch?: readonly StackAction[] | undefined
      readonly onNoMatch?: readonly StackAction[] | undefined
    }
  | {
      readonly type: 'if'
      readonly when: PredicateExpr
      readonly onTrue: readonly StackAction[]
      readonly onFalse?: readonly StackAction[] | undefined
    }
  | {
      readonly type: 'assert'
      readonly when: PredicateExpr
      readonly message: BindingExpr
      readonly title?: BindingExpr | undefined
      readonly severity?: 'block' | 'warn' | undefined
    }
  | {
      readonly type: 'confirm'
      readonly title: BindingExpr
      readonly message: BindingExpr
      readonly actionLabel?: string | undefined
      readonly onConfirm?: readonly StackAction[] | undefined
    }
  | {
      readonly type: 'feedback'
      readonly tone: 'success' | 'error' | 'warning'
      readonly message?: BindingExpr | undefined
      readonly speak?: BindingExpr | undefined
    }
  | {
      readonly type: 'focusField'
      readonly fieldId?: string | undefined
      readonly stateKey?: string | undefined
    }
  | {
      readonly type: 'freshnessCheck'
      /** Key in `spec.orchestrations` for a read-only (`mode: 'query'`) live JDE verification call. */
      readonly binding: string
      readonly inputs: Readonly<Record<string, BindingExpr>>
      /** State path holding the staged rows to compare against live JDE rows. */
      readonly stagedRowsPath: string
      /** Composite identity key fields matching staged rows to live JDE rows. */
      readonly keys: readonly string[]
      /** Optional field expectations checked on every matched row. */
      readonly expect?: readonly CompareFieldExpectation[] | undefined
      /** Optional state key updated with the fresh rows on pass. */
      readonly targetStateKey?: string | undefined
      /** Optional custom guidance shown when drift or truncation aborts the submit as `not-sent`. */
      readonly message?: BindingExpr | undefined
    }
  | { readonly type: 'resetState' }

export interface ActionButtonSpec {
  readonly id: string
  readonly label: string
  /** Optional subtitle shown when rendered inside a UX One Springboard tile grid. */
  readonly description?: string | undefined
  /** Optional JDE App ID badge (e.g. `P4210`, `P41202`) shown on Springboard tiles. */
  readonly badge?: string | undefined
  /** Optional rugged physical keypad shortcut (e.g. `F1`–`F10`, `Enter`, `Escape`). */
  readonly hotkey?: string | undefined
  readonly variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | undefined
  readonly disabled?: PredicateExpr | undefined
  readonly visible?: PredicateExpr | undefined
  readonly actions: readonly StackAction[]
}

export interface SelectOptionSpec {
  readonly value: string
  readonly label: string
}

export interface DynamicOptionsSpec {
  readonly rowsPath: string
  readonly valueKey: string
  readonly labelKey?: string | undefined
}

/** Zero-orchestration live JD Edwards UDC (`F0005`) dropdown source (`sy` / `rt`). */
export interface UdcSourceSpec {
  readonly sy: string
  readonly rt: string
}

export type StackTarget = 'e1' | 'android' | 'ios' | 'ignition'

export interface TagBindingSpec {
  /** Logical label shown in Studio and Ignition Designer bindings. */
  readonly label: string
  /** Default Ignition OPC-UA / PLC tag path (overridable in Designer via props.tagInputs/tagOutputs). */
  readonly defaultPath?: string | undefined
  readonly mode: 'read' | 'write'
  readonly dataType?: 'string' | 'number' | 'boolean' | undefined
  /** Require `Good` OPC-UA quality before allowing mutations that read this tag (default: true). */
  readonly requireGoodQuality?: boolean | undefined
}

export interface ScanClassificationRule {
  readonly id: string
  readonly label: string
  readonly tone?: BadgeTone | undefined
  /** Case-insensitive prefix matched against trimmed barcode text (e.g. `LOC-`, `LOT:`). */
  readonly prefix?: string | undefined
  /** Optional regex pattern matched against trimmed barcode text. */
  readonly pattern?: string | undefined
  /** Strips `prefix` before storing the matched barcode value. */
  readonly stripPrefix?: boolean | undefined
  /** Optional state key to write the matched value into (defaults to the scan field's `stateKey`). */
  readonly targetStateKey?: string | undefined
  /** Optional Tier-1 declarative actions executed when this barcode rule matches. */
  readonly onMatch?: readonly StackAction[] | undefined
}

export interface GeofenceFieldSpec {
  readonly latitude: number
  readonly longitude: number
  readonly radiusMeters: number
  readonly label?: string | undefined
}

/** One search mode inside a multi-mode `lookup` field (`Scan`, `Text`, `Date`, etc.). */
export interface SearchModeSpec {
  readonly id: string
  readonly label: string
  readonly kind: 'scan' | 'text' | 'date'
  /** Key in `spec.orchestrations` (`mode: 'query'` only). */
  readonly binding: string
  /** Input parameter name passed to `binding` with the operator's search term. */
  readonly queryInput: string
  readonly keyboard?: 'default' | 'numeric' | 'none' | undefined
  readonly placeholder?: string | undefined
}

export interface FormFieldSpec {
  readonly id: string
  readonly kind:
    | 'text'
    | 'textarea'
    | 'number'
    | 'quantity'
    | 'scan'
    | 'select'
    | 'lookup'
    | 'date'
    | 'switch'
    | 'signature'
    | 'location'
    | 'rfidBatch'
    | 'scaleWeight'
  readonly label: string
  readonly stateKey: string
  readonly placeholder?: string | undefined
  readonly hint?: string | undefined
  readonly options?: readonly SelectOptionSpec[] | undefined
  readonly optionsSource?: DynamicOptionsSpec | undefined
  readonly udc?: UdcSourceSpec | undefined
  readonly lookupBinding?: string | undefined
  readonly lookupQueryInput?: string | undefined
  readonly lookupValueKey?: string | undefined
  readonly lookupLabelKey?: string | undefined
  /** Optional multi-mode search bar (`Scan | Supplier | Date`) wired to `LookupField` & native `LookupSearch`. */
  readonly searchModes?: readonly SearchModeSpec[] | undefined
  /** Hardware keyboard-wedge suffix that keeps accumulating a multi-part scan (e.g. `.`). */
  readonly accumulateSuffix?: string | undefined
  /** Clears the scan field after `onScan` / rule routing so the next wedge scan starts empty. */
  readonly clearOnScan?: boolean | undefined
  /** Declarative Tier-1 barcode classification & routing rules (zero remote JS). */
  readonly scanRules?: readonly ScanClassificationRule[] | undefined
  /** Maps GS1-128 Application Identifiers (`01`, `10`, `17`, `37`) -> Stack state keys on scan. */
  readonly gs1Map?: Readonly<Record<string, string>> | undefined
  /** Optional yard/plant geofence radius checked on `location` fields. */
  readonly geofence?: GeofenceFieldSpec | undefined
  /** Optional UHF RFID multi-EPC capture settings for `rfidBatch` fields (Zebra RFD40/8500). */
  readonly rfid?: RfidBatchFieldSpec | undefined
  /** Optional Bluetooth/serial weigh scale validation & tare settings for `scaleWeight` fields. */
  readonly scale?: ScaleWeightFieldSpec | undefined
  /** Declarative actions triggered when an operator scans or presses Enter in a `scan` field. */
  readonly onScan?: readonly StackAction[] | undefined
  /** Static unit of measure badge for `quantity` fields (e.g. `EA`, `CS`, `LB`). */
  readonly unit?: string | undefined
  /** Optional state path holding a dynamic unit of measure for `quantity` fields. */
  readonly unitKey?: string | undefined
  readonly required?: boolean | undefined
  /** Dynamic requiredness predicate evaluated against session/row context. */
  readonly requiredWhen?: PredicateExpr | undefined
  /** Column span inside a 2-column form (`2` spans full width). */
  readonly colSpan?: 1 | 2 | undefined
  readonly maxLength?: number | undefined
  /** Optional JD Edwards Data Dictionary alias (e.g. `LITM`, `MCU`, `LOTN`, `LOTS`, `AN8`). */
  readonly ddAlias?: string | undefined
  /** Optional JD Edwards Data Dictionary display decimals (`CDEC`). */
  readonly decimals?: number | undefined
  /** Indicates whether field metadata came from JD Edwards metadata or was inferred locally. */
  readonly metadataSource?: 'jde' | 'inferred' | undefined
  readonly min?: number | undefined
  readonly max?: number | undefined
  /** Dynamic numeric minimum bound evaluated against session/row context. */
  readonly minExpr?: BindingExpr | undefined
  /** Dynamic numeric maximum bound evaluated against session/row context. */
  readonly maxExpr?: BindingExpr | undefined
  readonly step?: number | undefined
  readonly rows?: number | undefined
  readonly disabled?: PredicateExpr | undefined
  readonly visible?: PredicateExpr | undefined
  /** Read-only cascading actions (e.g., refresh dependent lookup options) triggered when the value changes. */
  readonly onChange?: readonly StackAction[] | undefined
}

export interface FormValidationRule {
  readonly id: string
  /** Optional state key to attach the inline error to; omit for a form-level validation banner. */
  readonly fieldKey?: string | undefined
  /** `'block'` (default) prevents submission; `'warn'` requires explicit operator confirmation. */
  readonly severity?: 'block' | 'warn' | undefined
  /** Rule triggers a validation error whenever this predicate evaluates to true. */
  readonly when: PredicateExpr
  readonly message: BindingExpr
}

export type ChartType = 'bar' | 'horizontalBar' | 'donut'
export type ChartAggregate = 'sum' | 'count' | 'avg'
export type SplitRatio = 'equal' | 'wideLeft' | 'wideRight'

export type BadgeTone = 'success' | 'danger' | 'warning' | 'neutral' | 'info'
export type ColumnFormat = 'text' | 'currency' | 'number' | 'percent' | 'date' | 'jdeJulian'
export type ColumnWidth = 'compact' | 'auto' | 'wide'
export type MetricAggregate = 'count' | 'sum' | 'avg' | 'min' | 'max'
export type ColumnFormulaOp = 'add' | 'sub' | 'mul' | 'div'

export interface ColumnFormulaSpec {
  readonly op: ColumnFormulaOp
  readonly leftKey: string
  readonly rightKey: string
}

export interface TableColumnSpec {
  readonly key: string
  readonly label: string
  readonly format?: ColumnFormat | undefined
  readonly width?: ColumnWidth | undefined
  /** Optional live summary footer aggregation computed across filtered rows. */
  readonly summary?: 'sum' | 'avg' | 'count' | undefined
  /** JDE Data Dictionary implied decimal shift (`CDEC`): divides raw integer by `10^decimalShift`. */
  readonly decimalShift?: number | undefined
  /** Static ISO 4217 currency code (e.g. `EUR`, `CAD`, `JPY`) when `format === 'currency'`. */
  readonly currencyCode?: string | undefined
  /** Row property holding dynamic ISO currency code (e.g. `F4201_CRCD`) when `format === 'currency'`. */
  readonly currencyKey?: string | undefined
  readonly toneMap?: Readonly<Record<string, BadgeTone>> | undefined
  readonly template?: string | undefined
  readonly formula?: ColumnFormulaSpec | undefined
  readonly editable?: boolean | undefined
  readonly editType?: 'text' | 'number' | 'select' | undefined
  readonly editOptions?: readonly SelectOptionSpec[] | undefined
  /** Declarative inline validation rules enforced on editable grid cells and before bulk/repeating posts. */
  readonly required?: boolean | undefined
  readonly requiredWhen?: PredicateExpr | undefined
  readonly min?: number | undefined
  readonly max?: number | undefined
  readonly minExpr?: BindingExpr | undefined
  readonly maxExpr?: BindingExpr | undefined
  readonly maxLength?: number | undefined
  readonly pattern?: string | undefined
}

export interface TableRowRuleSpec {
  readonly id: string
  readonly when: PredicateExpr
  readonly tone: 'danger' | 'warning' | 'success' | 'info'
  /** Optional tooltip reason shown when hovering a highlighted row. */
  readonly label?: string | undefined
}

/** Bound aggregate rendered in a grouped table/list header (evaluated via canonical `aggregate()`). */
export interface TableGroupAggregateSpec {
  readonly label: string
  readonly op: 'count' | 'sum' | 'min' | 'max' | 'avg'
  readonly field?: string | undefined
  readonly format?: ColumnFormat | undefined
}

/** Interactive group header configuration (bound totals + group-scoped actions) for `groupBy` tables. */
export interface TableGroupHeaderSpec {
  readonly aggregates?: readonly TableGroupAggregateSpec[] | undefined
  readonly actions?: readonly ActionButtonSpec[] | undefined
}

export interface TableBulkActionSpec {
  readonly label: string
  readonly binding: string
  readonly inputs: Readonly<Record<string, BindingExpr>>
  /** Optional business key fields on each table row used to derive stable bulk row identity via `identity-key.ts`. */
  readonly rowKeyFields?: readonly string[] | undefined
  /** Optional `StackSpec.approvals` policy ID enforced on every selected row before dispatching. */
  readonly approvalPolicyId?: string | undefined
  /** Optional per-row `$item` amount expression evaluated against `approvalPolicyId` (falls back to policy `amountExpr`). */
  readonly approvalAmountExpr?: BindingExpr | undefined
  /** Optional per-row `$item` requester expression evaluated for SOX separation of duties on bulk rows. */
  readonly approvalRequesterExpr?: BindingExpr | undefined
  readonly confirm?: boolean | undefined
  readonly onSuccess?: readonly StackAction[] | undefined
}

/** Optional thumb-friendly card layout rendered on Android handheld viewports (`viewport="handheld"`). */
export interface TableMobileCardSpec {
  readonly titleKey: string
  readonly subtitleKey?: string | undefined
  readonly badgeKey?: string | undefined
  readonly metricKey?: string | undefined
  readonly detailKeys?: readonly string[] | undefined
}

export interface FactItemSpec {
  readonly label: string
  readonly value: BindingExpr
  readonly format?: ColumnFormat | undefined
  readonly decimalShift?: number | undefined
  readonly currencyCode?: string | undefined
  readonly currencyKey?: string | undefined
}

export interface MetricItemSpec {
  readonly id: string
  readonly label: string
  readonly rowsPath: string
  readonly aggregate: MetricAggregate
  readonly fieldKey?: string | undefined
  /** Optional per-row binary formula (e.g. `UORG * UPRC`) aggregated across all rows. */
  readonly formula?: ColumnFormulaSpec | undefined
  readonly format?: ColumnFormat | undefined
  readonly decimalShift?: number | undefined
  readonly currencyCode?: string | undefined
  /** Optional per-row filter predicate (evaluated with `$item`) for UX One Watchlist exception slices. */
  readonly where?: PredicateExpr | undefined
  /** UX One Watchlist warning threshold. */
  readonly warningThreshold?: number | undefined
  /** UX One Watchlist critical threshold. */
  readonly criticalThreshold?: number | undefined
  /** Direction for threshold alerting (`above` = alert when value ≥ threshold; `below` = value ≤ threshold). */
  readonly thresholdDirection?: 'above' | 'below' | undefined
  /** Optional state key toggled when clicking this KPI tile to filter a table. */
  readonly filterStateKey?: string | undefined
  /** Optional value written to `filterStateKey` when clicking this KPI tile. */
  readonly filterValue?: string | undefined
  /** Optional live EnterpriseOne Watchlist UDO ID evaluated via `/watchlist.ais`. */
  readonly watchlistId?: string | undefined
  /** Optional live EnterpriseOne Widget ID evaluated via `/widget.ais`. */
  readonly widgetId?: string | undefined
  /** Optional Stack actions run when clicking this KPI tile (UX One Alert → Act drill-down). */
  readonly onClick?: readonly StackAction[] | undefined
}

export interface TabsPaneSpec {
  readonly key: string
  readonly label: string
  /** Optional live count badge expression (e.g. `{ $count: 'stagedLines' }`). */
  readonly countExpr?: BindingExpr | undefined
  readonly blocks: readonly StackBlock[]
}

type StringOrTemplate = string | { readonly $template: string }

export type StackBlock =
  | {
      readonly kind: 'progress'
      readonly id: string
      readonly label: StringOrTemplate
      readonly value: BindingExpr
      readonly max: BindingExpr
      readonly unit?: StringOrTemplate | undefined
      readonly visible?: PredicateExpr | undefined
    }
  | {
      readonly kind: 'banner'
      readonly id: string
      readonly tone: 'info' | 'warning' | 'danger' | 'success'
      readonly title?: BindingExpr | undefined
      readonly message: BindingExpr
      readonly visible?: PredicateExpr | undefined
    }
  | {
      readonly kind: 'section'
      readonly id: string
      readonly title: string
      readonly description?: string | undefined
      readonly step?: number | undefined
      readonly collapsible?: boolean | undefined
      readonly defaultCollapsed?: boolean | undefined
      readonly blocks: readonly StackBlock[]
      readonly visible?: PredicateExpr | undefined
    }
  | {
      readonly kind: 'tabs'
      readonly id: string
      /** Optional state key mirroring the active tab key (session owns active tab by default). */
      readonly stateKey?: string | undefined
      readonly tabs: readonly TabsPaneSpec[]
      readonly visible?: PredicateExpr | undefined
    }
  | {
      readonly kind: 'form'
      readonly id: string
      readonly columns?: 1 | 2 | undefined
      readonly fields: readonly FormFieldSpec[]
      readonly validations?: readonly FormValidationRule[] | undefined
      readonly actions: readonly ActionButtonSpec[]
      readonly visible?: PredicateExpr | undefined
    }
  | {
      readonly kind: 'facts'
      readonly id: string
      readonly title?: string | undefined
      readonly items: readonly FactItemSpec[]
      readonly visible?: PredicateExpr | undefined
    }
  | {
      readonly kind: 'metrics'
      readonly id: string
      readonly title?: string | undefined
      readonly items: readonly MetricItemSpec[]
      readonly visible?: PredicateExpr | undefined
    }
  | {
      readonly kind: 'table'
      readonly id: string
      readonly title: string
      readonly rowsPath: string
      readonly columns: readonly TableColumnSpec[]
      readonly filterField?: string | undefined
      readonly filterStateKey?: string | undefined
      readonly filterLabel?: string | undefined
      readonly emptyMessage?: string | undefined
      readonly selectStateKey?: string | undefined
      readonly rowActionLabel?: string | undefined
      readonly rowActionDisabled?: PredicateExpr | undefined
      readonly rowActions?: readonly StackAction[] | undefined
      /** Multiple per-row buttons with `$item` visibility and disabled predicates. */
      readonly rowButtons?: readonly ActionButtonSpec[] | undefined
      readonly bulkAction?: TableBulkActionSpec | undefined
      /** Enable adding new line items directly into the table state array (for repeating grid entry). */
      readonly allowAddRow?: boolean | undefined
      /** Enable removing individual rows from the table state array. */
      readonly allowDeleteRow?: boolean | undefined
      /** Show the JDE Query By Example (QBE) per-column filter row open by default. */
      readonly qbeRow?: boolean | undefined
      /** Optional column key used to group table rows into collapsible subtotal buckets. */
      readonly groupBy?: string | undefined
      /** Optional interactive group header totals and group-scoped action buttons (e.g. Move pallet, Print label). */
      readonly groupHeader?: TableGroupHeaderSpec | undefined
      /** Conditional row highlighting rules evaluated per row (`$item`) for UX One exception severity styling. */
      readonly rowRules?: readonly TableRowRuleSpec[] | undefined
      /** Optional default values used when adding a new line item row. */
      readonly newRowTemplate?: Readonly<Record<string, LiteralValue>> | undefined
      /** Optional thumb-friendly handheld record card mapping for Android/mobile viewports. */
      readonly mobileCardTemplate?: TableMobileCardSpec | undefined
      readonly pageSize?: number | undefined
      readonly searchable?: boolean | undefined
      readonly sortable?: boolean | undefined
      readonly exportable?: boolean | undefined
      readonly visible?: PredicateExpr | undefined
    }
  | {
      readonly kind: 'chart'
      readonly id: string
      readonly title: string
      readonly chartType?: ChartType | undefined
      readonly rowsPath: string
      readonly labelKey: string
      readonly valueKey?: string | undefined
      readonly aggregate?: ChartAggregate | undefined
      readonly format?: ColumnFormat | undefined
      readonly maxBars?: number | undefined
      /** Optional state key updated when clicking a bar/slice to cross-filter tables or cards. */
      readonly filterStateKey?: string | undefined
      readonly emptyMessage?: string | undefined
      readonly visible?: PredicateExpr | undefined
    }
  | {
      readonly kind: 'actions'
      readonly id: string
      /** `buttons` renders a horizontal action bar; `tiles` renders a UX One JDE Springboard grid. */
      readonly layout?: 'buttons' | 'tiles' | undefined
      readonly buttons: readonly ActionButtonSpec[]
      readonly visible?: PredicateExpr | undefined
    }
  | {
      readonly kind: 'rawResponse'
      readonly id: string
      readonly label: string
      readonly valuePath: string
      readonly visible?: PredicateExpr | undefined
    }
  | {
      readonly kind: 'split'
      readonly id: string
      readonly ratio?: SplitRatio | undefined
      readonly left: readonly StackBlock[]
      readonly right: readonly StackBlock[]
      readonly visible?: PredicateExpr | undefined
    }
  | {
      readonly kind: 'attachments'
      readonly id: string
      readonly title: string
      readonly binding: string
      readonly inputs: Readonly<Record<string, BindingExpr>>
      /** Optional zero-orchestration native AIS Media Object (`F00165`) structure & key bindings. */
      readonly mediaObject?:
        | {
            readonly structure: string
            readonly keyInputs: readonly BindingExpr[]
          }
        | undefined
      /** Inline document preview mode for desktop PDFs/images (`list` = links only, `inline`/`split` = embedded viewer). */
      readonly preview?: 'list' | 'inline' | 'split' | undefined
      /** When true, automatically loads Media Object notes and attachment lists whenever keys change. */
      readonly autoLoad?: boolean | undefined
      /** Optional property name holding plain-text Media Object notes (defaults to `text`). */
      readonly textKey?: string | undefined
      /** Optional dot-path inside the reply holding attachment rows (e.g. `attachments`). */
      readonly itemsPath?: string | undefined
      /** Optional row property for the display name of an attachment link (defaults to `name`). */
      readonly nameKey?: string | undefined
      /** Optional row property for an allowlisted http(s) attachment URL (defaults to `url`). */
      readonly urlKey?: string | undefined
      /** Optional `mode: 'mutation'` orchestration binding for adding a new Media Object text note. */
      readonly addBinding?: string | undefined
      /** Optional input name used to send the new text note (defaults to `Text`). */
      readonly addNoteInput?: string | undefined
      /** Optional `mode: 'mutation'` orchestration binding for binary Media Object file upload (`F00165`). */
      readonly uploadBinding?: string | undefined
      /** Allowed file extensions for binary Media Object uploads (defaults to PDF, images, CSV/XLSX). */
      readonly acceptedFileTypes?: readonly string[] | undefined
      /** Maximum binary attachment size in MB (defaults to 5 MB). */
      readonly maxFileSizeMb?: number | undefined
      readonly emptyMessage?: string | undefined
      readonly visible?: PredicateExpr | undefined
    }
  | {
      readonly kind: 'fileUpload'
      readonly id: string
      readonly title: string
      readonly description?: string | undefined
      readonly targetStateKey: string
      readonly requiredColumns?: readonly string[] | undefined
      readonly maxRows?: number | undefined
      readonly visible?: PredicateExpr | undefined
    }
  | {
      readonly kind: 'decisionBar'
      readonly id: string
      readonly title?: string | undefined
      readonly policyId: string
      /** Optional ISO timestamp binding used to compute SLA countdown & breach indicators. */
      readonly submittedAtExpr?: BindingExpr | undefined
      readonly showSla?: boolean | undefined
      readonly visible?: PredicateExpr | undefined
    }

export interface StackCardGuard {
  /** Navigation to this card is allowed only when this predicate evaluates to true. */
  readonly allow: PredicateExpr
  /** Guidance shown when navigation is blocked by this guard. */
  readonly message: BindingExpr
}

export interface StackCard {
  readonly id: string
  readonly title: string
  readonly description?: string | undefined
  readonly guard?: StackCardGuard | undefined
  readonly onEnter?: readonly StackAction[] | undefined
  /** Optional live operations auto-refresh interval in seconds (runs read-only `onEnter` lookups). */
  readonly refreshSeconds?: number | undefined
  /** Optional Text-to-Speech prompt read aloud when entering this card in hands-free picking mode. */
  readonly speakOnEnter?: string | undefined
  readonly blocks: readonly StackBlock[]
}

/** Opt-in revisioned durable draft persistence scoped by `(env, userId, branchPlant, stackId, scopeKey)`. */
export interface StackDraftSpec {
  /** State keys saved in the revisioned draft snapshot. */
  readonly keys: readonly string[]
  /** Optional expression resolving the active document scope (e.g. `{{state.orderNumber}}`). */
  readonly scopeKey?: BindingExpr | undefined
  /** Enforce monotonic draft revisions (defaults to `true`). */
  readonly revisioned?: boolean | undefined
  /** How an existing draft is restored on open (`'prompt'` asks operator; `'auto'` restores silently). */
  readonly resume?: 'prompt' | 'auto' | undefined
  /** Maximum UTF-8 byte size for a saved draft blob (defaults to 262_144). */
  readonly maxBytes?: number | undefined
}

export interface StackMeta {
  readonly id: string
  readonly title: string
  readonly subtitle?: string | undefined
  readonly description?: string | undefined
  readonly docUrl?: string | undefined
  readonly navigation?: 'tabs' | 'stepper' | undefined
  readonly printable?: boolean | undefined
  readonly emailBinding?: string | undefined
  /** Declared runtime targets for this Stack (defaults to `['e1']` when omitted). */
  readonly targets?: readonly StackTarget[] | undefined
  /** Optional revisioned durable draft configuration for multi-line staging workflows. */
  readonly draft?: StackDraftSpec | undefined
  /** Optional employee-derived workflow entitlements required to launch or post (distinct from AIS role). */
  readonly requiredEntitlements?: readonly string[] | undefined
  /** Optional localization dictionary keyed by JDE `LNGP` (`S`, `F`, `D`) or BCP-47 locale (`es-MX`). */
  readonly translations?: Readonly<Record<string, Readonly<Record<string, string>>>> | undefined
  /** Optional Watchlist alert rules monitored by the Player notification bell drawer. */
  readonly watchlistAlerts?:
    | readonly {
        readonly watchlistId: string
        readonly label?: string | undefined
        readonly minCount?: number | undefined
      }[]
    | undefined
  /** Optional Mode A canary rollout policy controlling device eligibility in Player catalogs. */
  readonly rollout?:
    | {
        readonly ring: 'canary' | 'pilot' | 'all'
        readonly percentage: number
      }
    | undefined
}

/** Returns normalized runtime targets for a Stack (`['e1']` when omitted). */
export function resolveStackTargets(spec: StackSpec): readonly StackTarget[] {
  const raw = spec.meta.targets
  if (raw === undefined || raw.length === 0) {
    return ['e1']
  }
  const unique = [
    ...new Set(
      raw.filter(
        (t): t is StackTarget => t === 'e1' || t === 'android' || t === 'ios' || t === 'ignition',
      ),
    ),
  ]
  return unique.length > 0 ? unique : ['e1']
}

/** Reactive read-only data resource automatically evaluated when its `params` or `enabled` predicate change. */
export interface ResourceSpec {
  /** Key in `spec.orchestrations` (`mode: 'query'` only). Mutually exclusive with `mediaObject`. */
  readonly binding?: string | undefined
  /** Reactive input bindings passed to `binding` whenever evaluated values change. */
  readonly params?: Readonly<Record<string, BindingExpr>> | undefined
  /** Optional native AIS Media Object (`F00165`) resource auto-loaded whenever `keyInputs` change. */
  readonly mediaObject?:
    | {
        readonly structure: string
        readonly keyInputs: readonly BindingExpr[]
      }
    | undefined
  /** Optional predicate gating execution (only fetches when true). */
  readonly enabled?: PredicateExpr | undefined
  /** State key where fetched data is stored (defaults to the resource ID). */
  readonly targetStateKey?: string | undefined
  /** Optional list of card IDs where this resource is active (omit to stay active on all cards). */
  readonly cardIds?: readonly string[] | undefined
  /** Optional scoped offline read snapshot caching (`ttlSeconds`) for read-only query resources. */
  readonly cacheOffline?: OfflineCacheSpec | undefined
}

export type SignalSourceKind = 'cafeone' | 'opcua' | 'gatewayStream'

/** Cross-target read-only external signal binding (CafeOne live row sync, Ignition OPC-UA, or Gateway stream). */
export interface SignalBindingSpec {
  readonly label: string
  readonly source: SignalSourceKind
  /** Source key (e.g. CafeOne interconnect key `'1'` / `'DOCO'`, OPC-UA tag path, or stream channel). */
  readonly key?: string | undefined
  /** Optional state key updated automatically when this signal changes (used by `cafeone` and `gatewayStream`). */
  readonly targetStateKey?: string | undefined
  /** Optional default path (e.g. Ignition OPC-UA tag path or gateway stream endpoint). */
  readonly defaultPath?: string | undefined
  readonly dataType?: 'string' | 'number' | 'boolean' | undefined
  /** Require `Good` quality before mutations reading this signal (OPC-UA / hardware streams). */
  readonly requireGoodQuality?: boolean | undefined
}

export type TransactionStepSpec =
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'orchestration'
      readonly binding: string
      readonly inputs: Readonly<Record<string, BindingExpr>>
      readonly repeatingRowsPath?: string | undefined
      readonly repeatingInputs?: Readonly<Record<string, BindingExpr>> | undefined
      readonly maxRows?: number | undefined
      readonly maxBytes?: number | undefined
      readonly targetStateKey?: string | undefined
      readonly reconcile?: ReconcileBindingSpec | undefined
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'mediaUpload'
      readonly structure: string
      readonly keyInputs: readonly BindingExpr[]
      /** State key holding pending binary attachments (`{ fileName, mimeType, bytes }[]`). */
      readonly filesStateKey: string
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'forEach'
      /** State path holding the items to iterate (e.g. `pallets` or `stagedLines`). */
      readonly rowsPath: string
      /** Composite identity key fields on each item producing stable per-unit journal keys. */
      readonly itemKeyFields: readonly string[]
      /** Maximum items allowed in one bounded `forEach` plan (defaults to `200`). */
      readonly maxItems?: number | undefined
      readonly binding: string
      readonly inputs: Readonly<Record<string, BindingExpr>>
      /** Optional prior `forEach` step ID whose `idMap` maps `parentKeyField` temporary IDs to JDE server IDs. */
      readonly parentStepId?: string | undefined
      /** Optional state path holding child rows grouped under each parent item via `parentKeyField`. */
      readonly childRowsPath?: string | undefined
      /** Field on each child row (or current row when using `parentStepId`) linking to the parent container ID. */
      readonly parentKeyField?: string | undefined
      /** Field on each parent item matched by `parentKeyField` (defaults to `itemKeyFields[0]`). */
      readonly parentIdField?: string | undefined
      /** Per-child-row input bindings evaluated with `$item` = child row for `inputFormat: 'repeating'` calls. */
      readonly repeatingInputs?: Readonly<Record<string, BindingExpr>> | undefined
      readonly maxRows?: number | undefined
      /** Optional serialized UTF-8 byte cap checked across every unit BEFORE unit 0 is sent. */
      readonly maxBytes?: number | undefined
      /** Optional client temporary ID field mapped to JDE's assigned server ID in `stepOutputs[id].idMap`. */
      readonly tempIdField?: string | undefined
      /** Optional dot-path inside the AIS reply extracting the JDE-assigned server ID for `idMap`. */
      readonly serverIdPath?: string | undefined
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'printLabel'
      readonly zplTemplate: string
      readonly copies?: BindingExpr | undefined
      readonly printerEndpoint?: BindingExpr | undefined
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'freshness'
      readonly binding: string
      readonly inputs: Readonly<Record<string, BindingExpr>>
      readonly stagedRowsPath: string
      readonly keys: readonly string[]
      readonly expect?: readonly CompareFieldExpectation[] | undefined
      readonly message?: BindingExpr | undefined
    }

/** Durable multi-step client Saga executed via `MutationJournal` with `$step.<id>.*` output chaining. */
export interface TransactionSpec {
  readonly label: string
  readonly description?: string | undefined
  /** Allow queuing this entire multi-step transaction + binary blobs when offline. */
  readonly offlineQueueable?: boolean | undefined
  readonly confirmTitle?: string | undefined
  readonly confirmMessage?: string | undefined
  readonly confirmActionLabel?: string | undefined
  readonly steps: readonly TransactionStepSpec[]
}

export interface ApprovalTierSpec {
  readonly id: string
  readonly label: string
  /** EnterpriseOne role authorized to approve up to `maxAmount` (e.g. `AP_ANALYST`, `VP_FINANCE`). Required unless `anyone` is true. */
  readonly role?: string | undefined
  /** Explicit opt-out: set to `true` to allow anyone to approve this tier without a JDE role check. */
  readonly anyone?: boolean | undefined
  /** Inclusive upper dollar/quantity threshold for this tier (omit for the top executive tier). */
  readonly maxAmount?: number | undefined
  /** Optional SLA target in hours before escalation warning/breach. */
  readonly slaHours?: number | undefined
  /** Optional escalation role notified when SLA breaches or operator lacks authority. */
  readonly escalateToRole?: string | undefined
}

/** Declarative multi-tier approval routing policy compiled to UI DecisionBar + JDE Workflow blueprint. */
export interface ApprovalPolicySpec {
  readonly label: string
  readonly amountExpr: BindingExpr
  readonly tiers: readonly ApprovalTierSpec[]
  /** Optional expression resolving the originating requester user ID for SOX separation of duties. */
  readonly requesterExpr?: BindingExpr | undefined
  /** When true, fail closed if requester identity is absent (cannot verify approver !== requester). */
  readonly requireRequesterForSod?: boolean | undefined
  /** Optional read-only query refreshed right before evaluating and dispatching an approval decision. */
  readonly refreshBeforeDecision?:
    | {
        readonly binding: string
        readonly inputs?: Readonly<Record<string, BindingExpr>> | undefined
        readonly targetStateKey: string
      }
    | undefined
  /** Require a non-empty justification before rejecting (defaults to `true`). */
  readonly requireReasonOnReject?: boolean | undefined
  readonly approveBinding: string
  readonly rejectBinding?: string | undefined
  readonly approveInputs: Readonly<Record<string, BindingExpr>>
  readonly rejectInputs?: Readonly<Record<string, BindingExpr>> | undefined
  /** Optional state key bound to the operator's approval/rejection justification text. */
  readonly reasonStateKey?: string | undefined
  readonly confirmTitle?: string | undefined
  readonly confirmMessage?: string | undefined
}

/** One observable fact in an author invariant: a dispatched write, the active card, or a state predicate. */
export type StackInvariantEvent =
  | { readonly mutation: string }
  | { readonly card: string }
  | { readonly when: PredicateExpr }

/** Temporal invariant checked over simulated (and optionally live) session traces; never vacuous. */
export type StackInvariantSpec =
  | {
      readonly kind: 'always'
      readonly holds: StackInvariantEvent
      readonly trigger?: StackInvariantEvent | undefined
    }
  | {
      readonly kind: 'alwaysNext'
      readonly trigger: StackInvariantEvent
      readonly next: StackInvariantEvent
    }
  | {
      readonly kind: 'eventually'
      readonly trigger: StackInvariantEvent
      readonly goal: StackInvariantEvent
      readonly withinSteps?: number | undefined
    }
  | {
      readonly kind: 'precedes'
      readonly before: StackInvariantEvent
      readonly after: StackInvariantEvent
    }

export interface StackSpec {
  readonly version: 1
  readonly meta: StackMeta
  readonly orchestrations: Readonly<Record<string, OrchestrationBinding>>
  /** Optional declarative multi-tier approval policies for `decisionBar` blocks & JDE Workflow export. */
  readonly approvals?: Readonly<Record<string, ApprovalPolicySpec>> | undefined
  /** Optional durable multi-step transactions (Sagas) with checkpoint-before-dispatch & step resume. */
  readonly transactions?: Readonly<Record<string, TransactionSpec>> | undefined
  /** Optional reactive read-only query & Media Object resources auto-refreshed on dependency changes. */
  readonly resources?: Readonly<Record<string, ResourceSpec>> | undefined
  /** Optional cross-target read-only external signals (live CafeOne row sync, OPC-UA tags, Gateway streams). */
  readonly signals?: Readonly<Record<string, SignalBindingSpec>> | undefined
  /** Optional Ignition Perspective OPC-UA / PLC tag declarations for `ignition` targets. */
  readonly tags?: Readonly<Record<string, TagBindingSpec>> | undefined
  readonly scripts?: Readonly<Record<string, StackScript>> | undefined
  /** Optional named pure derived expressions addressable via `{ $derived: 'name' }` or `{{derived.name}}`. */
  readonly derived?: Readonly<Record<string, BindingExpr>> | undefined
  readonly initialState: Readonly<Record<string, unknown>>
  /** Optional allowlist of `initialState` keys pre-filled from URL query parameters on load. */
  readonly urlParams?: readonly string[] | undefined
  /** Optional mapping of `initialState` keys pre-filled from CafeOne / Composite Page Form Interconnects. */
  readonly cafeOneParams?: Readonly<Record<string, string>> | undefined
  readonly initialCard: string
  readonly cards: readonly StackCard[]
  /** Optional author temporal invariants keyed by ID (e.g. approval precedes post). */
  readonly invariants?: Readonly<Record<string, StackInvariantSpec>> | undefined
}

const VALID_FORM_SERVICE_ACTIONS: ReadonlySet<string> = new Set(['R', 'C', 'U', 'D'])

function hasDisallowedQuerySubmitControl(fs: Record<string, unknown>): boolean {
  const raw = fs['submitControlId']
  if (raw === undefined || raw === null) {
    return false
  }
  if (typeof raw === 'string') {
    return raw.trim() !== ''
  }
  return true
}

function isMissingMutatingSubmitControl(
  mode: unknown,
  action: unknown,
  fs: Record<string, unknown>,
): boolean {
  if (mode !== 'mutation' || typeof action !== 'string' || action === 'R') {
    return false
  }
  return typeof fs['submitControlId'] !== 'string' || fs['submitControlId'].trim() === ''
}

function validateFormServiceIntent(
  mode: 'query' | 'mutation',
  fs: unknown,
  path: string,
): string | undefined {
  if (fs === undefined) {
    return undefined
  }
  if (!isRecord(fs)) {
    return `${path}.formService must be an object.`
  }
  if (typeof fs['formName'] !== 'string' || fs['formName'].trim() === '') {
    return `${path}.formService.formName must be a non-empty string.`
  }
  const action = fs['formServiceAction']
  if (mode === 'query' && action !== 'R') {
    return `${path} has mode "query" and cannot use mutating Form Service action "${String(action)}".`
  }
  if (typeof action !== 'string' || !VALID_FORM_SERVICE_ACTIONS.has(action)) {
    return `${path}.formService.formServiceAction must be "R", "C", "U", or "D".`
  }
  if (mode === 'query' && hasDisallowedQuerySubmitControl(fs)) {
    return `${path} has mode "query" and cannot declare formService.submitControlId (DoAction).`
  }
  if (isMissingMutatingSubmitControl(mode, action, fs)) {
    return `${path} has mutating Form Service action "${action}" and requires a non-empty formService.submitControlId (OK button ID).`
  }
  return undefined
}

function isNonEmptyScopedValue(value: unknown): boolean {
  if (typeof value === 'string') {
    return value.trim() !== ''
  }
  if (typeof value === 'number') {
    return Number.isFinite(value)
  }
  if (Array.isArray(value)) {
    return value.length > 0 && value.every(isNonEmptyScopedValue)
  }
  if (isRecord(value)) {
    const entries = Object.entries(value)
    return (
      entries.length > 0 && entries.every(([k, v]) => k.trim() !== '' && isNonEmptyScopedValue(v))
    )
  }
  return false
}

export function hasNonEmptyScopedInputs(
  inputs: unknown,
): inputs is Readonly<Record<string, unknown>> {
  if (!isRecord(inputs)) {
    return false
  }
  const entries = Object.entries(inputs)
  return (
    entries.length > 0 && entries.every(([k, v]) => k.trim() !== '' && isNonEmptyScopedValue(v))
  )
}

function collectNonEmptyStrings(items: unknown): ReadonlySet<string> | undefined {
  if (!Array.isArray(items) || items.length === 0) {
    return undefined
  }
  const out = new Set<string>()
  for (const item of items) {
    if (typeof item !== 'string' || item.trim() === '') {
      return undefined
    }
    out.add(item.trim())
  }
  return out
}

function hasValidNonKeyExpectation(expect: unknown, keyFields: ReadonlySet<string>): boolean {
  if (!Array.isArray(expect) || expect.length === 0) {
    return false
  }
  let hasNonKey = false
  for (const entry of expect) {
    if (!isRecord(entry) || typeof entry.field !== 'string' || entry.field.trim() === '') {
      return false
    }
    if (!keyFields.has(entry.field.trim())) {
      hasNonKey = true
    }
  }
  return hasNonKey
}

export function hasScopedReadbackMatch(rec: unknown): rec is ReconcileBindingSpec & {
  readonly inputs: Readonly<Record<string, BindingExpr>>
  readonly match: ReconcileMatchSpec & { readonly expect: readonly CompareFieldExpectation[] }
} {
  if (!isRecord(rec) || typeof rec.bindingKey !== 'string' || rec.bindingKey.trim() === '') {
    return false
  }
  if (!hasNonEmptyScopedInputs(rec.inputs) || !isRecord(rec.match)) {
    return false
  }
  const keyFields = collectNonEmptyStrings(rec.match.keys)
  return keyFields !== undefined && hasValidNonKeyExpectation(rec.match.expect, keyFields)
}

function validateEvidence(
  binding: Record<string, unknown>,
  path: string,
  bindings?: Record<string, unknown>,
): string | undefined {
  const evidence = binding.confirmationEvidence
  if (evidence === undefined) {
    return undefined
  }
  if (binding.mode !== 'mutation' || !isMutationConfirmationEvidence(evidence)) {
    return `${path}.confirmationEvidence must specify valid mutation confirmation criteria.`
  }
  if (evidence.requireReadback) {
    const rec = binding.reconcileBinding
    const key = isRecord(rec) ? rec.bindingKey : undefined
    if (
      typeof key !== 'string' ||
      key.trim() === '' ||
      (bindings !== undefined && (!isRecord(bindings[key]) || bindings[key].mode !== 'query'))
    ) {
      return `${path}.confirmationEvidence.requireReadback requires a reconcileBinding that names a query.`
    }
    if (!hasScopedReadbackMatch(rec)) {
      return `${path}.confirmationEvidence.requireReadback requires reconcileBinding.inputs and reconcileBinding.match with keys and at least one expect field.`
    }
  }
  return undefined
}

/**
 * Validates that an orchestration binding's declared `mode` and optional `formService` action are
 * mutually consistent (rejecting contradictory `mode: 'query'` + mutating `'C' | 'U' | 'A' | 'D'`
 * or unknown Form Service actions at both parse and runtime ingress).
 */
export function validateBindingIntent(binding: unknown, path = 'binding'): string | undefined {
  if (!isRecord(binding)) {
    return `${path} must be an object.`
  }
  const mode = binding['mode']
  if (mode !== 'query' && mode !== 'mutation') {
    return `${path}.mode must be "query" or "mutation".`
  }
  return (
    validateEvidence(binding, path) ?? validateFormServiceIntent(mode, binding['formService'], path)
  )
}

/** Runtime type guard narrowing a validated `OrchestrationBinding` to `QueryBinding`. */
export function isQueryBinding(binding: OrchestrationBinding): binding is QueryBinding {
  return binding.mode === 'query' && validateBindingIntent(binding) === undefined
}

/** Runtime type guard narrowing a validated `OrchestrationBinding` to `MutationBinding`. */
export function isMutationBinding(binding: OrchestrationBinding): binding is MutationBinding {
  return binding.mode === 'mutation' && validateBindingIntent(binding) === undefined
}

function checkBindingFormService(
  key: string,
  entry: Record<string, unknown>,
  errors: string[],
): void {
  const fs = entry.formService
  if (fs === undefined) {
    return
  }
  const path = `orchestrations.${key}.formService`
  if (!isRecord(fs)) {
    errors.push(`${path} must be an object.`)
    return
  }
  if (typeof fs.formName !== 'string' || fs.formName.trim() === '') {
    errors.push(`${path}.formName must be a non-empty string.`)
  }
  const action = fs.formServiceAction
  if (typeof action !== 'string' || !VALID_FORM_SERVICE_ACTIONS.has(action)) {
    errors.push(`${path}.formServiceAction must be "R", "C", "U", or "D".`)
  }
  if (entry.mode === 'query' && action !== 'R') {
    errors.push(
      `orchestrations.${key} has mode "query" and cannot use mutating Form Service action "${String(action)}".`,
    )
  }
  if (entry.mode === 'query' && hasDisallowedQuerySubmitControl(fs)) {
    errors.push(
      `orchestrations.${key} has mode "query" and cannot declare formService.submitControlId (DoAction).`,
    )
  }
  if (isMissingMutatingSubmitControl(entry.mode, action, fs)) {
    errors.push(
      `orchestrations.${key} has mutating Form Service action "${String(action)}" and requires a non-empty formService.submitControlId (OK button ID).`,
    )
  }
}

function checkBinding(key: string, entry: unknown, errors: string[]): void {
  if (!isRecord(entry)) {
    errors.push(`orchestrations.${key} must be an object.`)
    return
  }
  if (typeof entry.name !== 'string' || entry.name.trim() === '') {
    errors.push(`orchestrations.${key}.name must be a non-empty string.`)
  }
  if (typeof entry.label !== 'string' || entry.label.trim() === '') {
    errors.push(`orchestrations.${key}.label must be a non-empty string.`)
  }
  if (entry.mode !== 'query' && entry.mode !== 'mutation') {
    errors.push(`orchestrations.${key}.mode must be "query" or "mutation".`)
  }
  if (
    entry.inputFormat !== 'inputs' &&
    entry.inputFormat !== 'generic' &&
    entry.inputFormat !== 'repeating'
  ) {
    errors.push(`orchestrations.${key}.inputFormat must be "inputs", "generic", or "repeating".`)
  }
  checkBindingFormService(key, entry, errors)
}

const MAX_BLOCK_DEPTH = 20
const MAX_ACTION_DEPTH = 10

const VALID_PRINT_FORMATS = new Set(['zpl', 'jdeReport'])
const VALID_PRESENTATIONS = new Set(['card', 'drawer'])

const ACTION_VALIDATORS: Readonly<
  Record<
    StackAction['type'],
    (act: Record<string, unknown>, path: string, errors: string[], depth: number) => void
  >
> = {
  setState: (a, path, errors) => {
    checkRequiredString(a, 'key', path, errors)
    if (a.value === undefined) {
      errors.push(`${path}.value is required.`)
    }
  },
  navigate: (a, path, errors) => {
    checkRequiredString(a, 'cardId', path, errors)
    if (
      a.presentation !== undefined &&
      (typeof a.presentation !== 'string' || !VALID_PRESENTATIONS.has(a.presentation))
    ) {
      errors.push(`${path}.presentation must be "card" or "drawer".`)
    }
  },
  closeDrawer: () => {},
  callOrchestration: (a, path, errors, depth) => {
    checkRequiredString(a, 'binding', path, errors)
    if (!isRecord(a.inputs)) {
      errors.push(`${path}.inputs must be an object.`)
    }
    if (a.repeatingInputs !== undefined && !isRecord(a.repeatingInputs)) {
      errors.push(`${path}.repeatingInputs must be an object.`)
    }
    if (a.onSuccess !== undefined) {
      checkActionList(a.onSuccess, `${path}.onSuccess`, errors, depth + 1)
    }
    if (a.onFailure !== undefined) {
      checkActionList(a.onFailure, `${path}.onFailure`, errors, depth + 1)
    }
  },
  runScript: (a, path, errors) => {
    checkRequiredString(a, 'scriptId', path, errors)
  },
  openE1App: (a, path, errors) => {
    checkRequiredString(a, 'appId', path, errors)
    checkRequiredString(a, 'formId', path, errors)
    if (a.params !== undefined && !isRecord(a.params)) {
      errors.push(`${path}.params must be an object.`)
    }
  },
  openE1Ube: (a, path, errors) => {
    checkRequiredString(a, 'ubeId', path, errors)
  },
  openFastPath: (a, path, errors) => {
    checkRequiredString(a, 'command', path, errors)
  },
  openMessageCenter: () => {},
  sendE1Email: (a, path, errors) => {
    if (a.formTitle === undefined) {
      errors.push(`${path}.formTitle is required.`)
    }
    if (a.parameterizedURL === undefined) {
      errors.push(`${path}.parameterizedURL is required.`)
    }
  },
  sendE1MeetingInvite: (a, path, errors) => {
    if (a.formTitle === undefined) {
      errors.push(`${path}.formTitle is required.`)
    }
    if (a.parameterizedURL === undefined) {
      errors.push(`${path}.parameterizedURL is required.`)
    }
  },
  printLabel: (a, path, errors) => {
    checkRequiredString(a, 'label', path, errors, true)
    if (typeof a.format !== 'string' || !VALID_PRINT_FORMATS.has(a.format)) {
      errors.push(`${path}.format must be "zpl" or "jdeReport".`)
    }
    if (a.inputs !== undefined && !isRecord(a.inputs)) {
      errors.push(`${path}.inputs must be an object.`)
    }
  },
  runUbe: (a, path, errors) => {
    checkRequiredString(a, 'reportName', path, errors)
    checkRequiredString(a, 'reportVersion', path, errors)
  },
  writeTag: (a, path, errors) => {
    checkRequiredString(a, 'tag', path, errors)
    if (a.value === undefined) {
      errors.push(`${path}.value is required.`)
    }
  },
  runTransaction: (a, path, errors, depth) => {
    checkRequiredString(a, 'transactionId', path, errors)
    if (a.onSuccess !== undefined) {
      checkActionList(a.onSuccess, `${path}.onSuccess`, errors, depth + 1)
    }
    if (a.onFailure !== undefined) {
      checkActionList(a.onFailure, `${path}.onFailure`, errors, depth + 1)
    }
  },
  collection: (a, path, errors) => checkCollectionAction(a, path, errors),
  scanMatch: (a, path, errors, depth) => checkScanMatchAction(a, path, errors, depth),
  if: (a, path, errors, depth) => {
    if (!isRecord(a.when)) {
      errors.push(`${path}.when must be a predicate object.`)
    }
    checkActionList(a.onTrue, `${path}.onTrue`, errors, depth + 1)
    if (a.onFalse !== undefined) {
      checkActionList(a.onFalse, `${path}.onFalse`, errors, depth + 1)
    }
  },
  assert: (a, path, errors) => {
    if (!isRecord(a.when)) {
      errors.push(`${path}.when must be a predicate object.`)
    }
    if (a.message === undefined) {
      errors.push(`${path}.message is required.`)
    }
    if (a.severity !== undefined && a.severity !== 'block' && a.severity !== 'warn') {
      errors.push(`${path}.severity must be "block" or "warn".`)
    }
  },
  confirm: (a, path, errors, depth) => {
    if (a.title === undefined) {
      errors.push(`${path}.title is required.`)
    }
    if (a.message === undefined) {
      errors.push(`${path}.message is required.`)
    }
    if (a.onConfirm !== undefined) {
      checkActionList(a.onConfirm, `${path}.onConfirm`, errors, depth + 1)
    }
  },
  feedback: (a, path, errors) => {
    if (a.tone !== 'success' && a.tone !== 'error' && a.tone !== 'warning') {
      errors.push(`${path}.tone must be "success", "error", or "warning".`)
    }
  },
  focusField: (a, path, errors) => {
    const hasField = typeof a.fieldId === 'string' && a.fieldId.trim() !== ''
    const hasState = typeof a.stateKey === 'string' && a.stateKey.trim() !== ''
    if (!hasField && !hasState) {
      errors.push(`${path} must specify fieldId or stateKey.`)
    }
  },
  freshnessCheck: (a, path, errors) => {
    checkRequiredString(a, 'binding', path, errors)
    checkRequiredString(a, 'stagedRowsPath', path, errors)
    if (!isRecord(a.inputs)) {
      errors.push(`${path}.inputs must be an object.`)
    }
    if (!Array.isArray(a.keys) || a.keys.length === 0) {
      errors.push(`${path}.keys must be a non-empty array of field names.`)
    }
  },
  resetState: () => {},
}

function checkScanMatchAction(
  a: Record<string, unknown>,
  path: string,
  errors: string[],
  depth: number,
): void {
  checkRequiredString(a, 'rowsPath', path, errors)
  if (!isNonEmptyStringArray(a.keys)) {
    errors.push(`${path}.keys must be a non-empty array of row field keys.`)
  }
  if (a.pick !== undefined && a.pick !== 'first' && a.pick !== 'unique') {
    errors.push(`${path}.pick must be "first" or "unique".`)
  }
  if (a.onMatch !== undefined) {
    checkActionList(a.onMatch, `${path}.onMatch`, errors, depth + 1)
  }
  if (a.onNoMatch !== undefined) {
    checkActionList(a.onNoMatch, `${path}.onNoMatch`, errors, depth + 1)
  }
}

const VALID_COLLECTION_OPS: ReadonlySet<string> = new Set([
  'append',
  'upsert',
  'patch',
  'remove',
  'clear',
])

function checkCollectionAction(a: Record<string, unknown>, path: string, errors: string[]): void {
  if (typeof a.op !== 'string' || !VALID_COLLECTION_OPS.has(a.op)) {
    errors.push(`${path}.op must be "append", "upsert", "patch", "remove", or "clear".`)
  }
  checkRequiredString(a, 'target', path, errors)
  if (a.identity !== undefined && !Array.isArray(a.identity)) {
    errors.push(`${path}.identity must be an array of field keys.`)
  }
  if (a.values !== undefined && !isRecord(a.values)) {
    errors.push(`${path}.values must be an object.`)
  }
  if (a.onDuplicate !== undefined && a.onDuplicate !== 'reject' && a.onDuplicate !== 'merge') {
    errors.push(`${path}.onDuplicate must be "reject" or "merge".`)
  }
  if (a.max !== undefined && !isNonNegativeInt(a.max)) {
    errors.push(`${path}.max must be a non-negative integer.`)
  }
}

function checkAction(action: unknown, path: string, errors: string[], depth: number): void {
  if (depth > MAX_ACTION_DEPTH) {
    errors.push(`${path} exceeds maximum action nesting depth (${MAX_ACTION_DEPTH}).`)
    return
  }
  if (!isRecord(action)) {
    errors.push(`${path} must be an object.`)
    return
  }
  const type = action.type
  if (typeof type !== 'string' || !Object.hasOwn(ACTION_VALIDATORS, type)) {
    errors.push(`${path}.type must be a supported StackAction type.`)
    return
  }
  ACTION_VALIDATORS[type as StackAction['type']](action, path, errors, depth)
}

function checkActionList(raw: unknown, path: string, errors: string[], depth = 0): void {
  if (!Array.isArray(raw)) {
    errors.push(`${path} must be an array.`)
    return
  }
  raw.forEach((act, idx) => checkAction(act, `${path}[${idx}]`, errors, depth))
}

/** Validates an untrusted `StackAction[]` list recursively (including nested `onSuccess`). */
export function validateStackActions(actions: unknown, path = 'actions'): readonly string[] {
  const errors: string[] = []
  validateStackActionsShape(actions, path, errors)
  checkActionList(actions, path, errors, 0)
  return errors
}

function checkActionButton(btn: unknown, path: string, errors: string[]): void {
  if (!isRecord(btn)) {
    errors.push(`${path} must be an object.`)
    return
  }
  checkRequiredString(btn, 'id', path, errors)
  checkRequiredString(btn, 'label', path, errors, true)
  checkActionList(btn.actions, `${path}.actions`, errors, 0)
}

/** Validates a single untrusted `ActionButtonSpec` including its recursive `actions` array. */
export function validateActionButton(button: unknown, path = 'button'): readonly string[] {
  const errors: string[] = []
  validateActionButtonShape(button, path, errors)
  checkActionButton(button, path, errors)
  return errors
}

function checkActionButtons(raw: unknown, path: string, errors: string[]): void {
  if (!Array.isArray(raw)) {
    errors.push(`${path} must be an array.`)
    return
  }
  raw.forEach((btn, idx) => checkActionButton(btn, `${path}[${idx}]`, errors))
}

function checkFormFieldActions(fld: Record<string, unknown>, path: string, errors: string[]): void {
  if (fld.onChange !== undefined) {
    checkActionList(fld.onChange, `${path}.onChange`, errors, 0)
  }
  if (fld.onScan !== undefined) {
    checkActionList(fld.onScan, `${path}.onScan`, errors, 0)
  }
  if (Array.isArray(fld.scanRules)) {
    fld.scanRules.forEach((rule, idx) => {
      if (isRecord(rule) && rule.onMatch !== undefined) {
        checkActionList(rule.onMatch, `${path}.scanRules[${idx}].onMatch`, errors, 0)
      }
    })
  }
}

function checkFormBlock(block: Record<string, unknown>, path: string, errors: string[]): void {
  if (!Array.isArray(block.fields)) {
    errors.push(`${path}.fields must be an array.`)
  } else {
    block.fields.forEach((fld, idx) => {
      const fPath = `${path}.fields[${idx}]`
      if (!isRecord(fld)) {
        errors.push(`${fPath} must be an object.`)
        return
      }
      checkRequiredString(fld, 'id', fPath, errors)
      checkRequiredString(fld, 'kind', fPath, errors)
      checkRequiredString(fld, 'label', fPath, errors, true)
      checkRequiredString(fld, 'stateKey', fPath, errors, true)
      const suffix = fld.accumulateSuffix
      if (typeof suffix === 'string' && suffix.length > 0 && suffix.trim() === '') {
        errors.push(
          `${fPath}.accumulateSuffix must include a non-whitespace character or be empty.`,
        )
      }
      checkFormFieldActions(fld, fPath, errors)
    })
  }
  checkActionButtons(block.actions, `${path}.actions`, errors)
}

function checkTableBlock(block: Record<string, unknown>, path: string, errors: string[]): void {
  checkRequiredString(block, 'title', path, errors, true)
  checkRequiredString(block, 'rowsPath', path, errors, true)
  if (!Array.isArray(block.columns)) {
    errors.push(`${path}.columns must be an array.`)
  } else {
    block.columns.forEach((col, idx) => {
      if (!isRecord(col)) {
        errors.push(`${path}.columns[${idx}] must be an object.`)
        return
      }
      checkRequiredString(col, 'key', `${path}.columns[${idx}]`, errors, true)
      checkRequiredString(col, 'label', `${path}.columns[${idx}]`, errors, true)
    })
  }
  if (block.rowActions !== undefined) {
    checkActionList(block.rowActions, `${path}.rowActions`, errors, 0)
  }
  if (block.rowButtons !== undefined) {
    checkActionButtons(block.rowButtons, `${path}.rowButtons`, errors)
  }
  if (isRecord(block.bulkAction) && block.bulkAction.onSuccess !== undefined) {
    checkActionList(block.bulkAction.onSuccess, `${path}.bulkAction.onSuccess`, errors, 0)
  }
}

function checkLabeledItems(
  raw: unknown,
  path: string,
  errors: string[],
  checkOnClick = false,
): void {
  if (!Array.isArray(raw)) {
    errors.push(`${path} must be an array.`)
    return
  }
  raw.forEach((item, idx) => {
    if (!isRecord(item)) {
      errors.push(`${path}[${idx}] must be an object.`)
      return
    }
    checkRequiredString(item, 'label', `${path}[${idx}]`, errors, true)
    if (checkOnClick && item.onClick !== undefined) {
      checkActionList(item.onClick, `${path}[${idx}].onClick`, errors, 0)
    }
  })
}

function checkContainerBlocks(raw: unknown, path: string, errors: string[], depth: number): void {
  if (!Array.isArray(raw)) {
    errors.push(`${path} must be an array.`)
    return
  }
  raw.forEach((child, idx) => checkBlock(child, `${path}[${idx}]`, errors, depth + 1))
}

const BLOCK_VALIDATORS: Readonly<
  Record<
    BespokeKind,
    (block: Record<string, unknown>, path: string, errors: string[], depth: number) => void
  >
> = {
  section: (b, path, errors, depth) => {
    checkRequiredString(b, 'title', path, errors, true)
    checkContainerBlocks(b.blocks, `${path}.blocks`, errors, depth)
  },
  split: (b, path, errors, depth) => {
    checkContainerBlocks(b.left, `${path}.left`, errors, depth)
    checkContainerBlocks(b.right, `${path}.right`, errors, depth)
  },
  tabs: (b, path, errors, depth) => checkTabsBlock(b, path, errors, depth),
  form: (b, path, errors) => checkFormBlock(b, path, errors),
  facts: (b, path, errors) => checkLabeledItems(b.items, `${path}.items`, errors),
  metrics: (b, path, errors) => checkLabeledItems(b.items, `${path}.items`, errors, true),
  table: (b, path, errors) => checkTableBlock(b, path, errors),
  chart: (b, path, errors) => {
    checkRequiredString(b, 'title', path, errors, true)
    checkRequiredString(b, 'rowsPath', path, errors, true)
    checkRequiredString(b, 'labelKey', path, errors, true)
  },
  actions: (b, path, errors) => checkActionButtons(b.buttons, `${path}.buttons`, errors),
  rawResponse: (b, path, errors) => {
    checkRequiredString(b, 'label', path, errors, true)
    checkRequiredString(b, 'valuePath', path, errors, true)
  },
  attachments: (b, path, errors) => {
    checkRequiredString(b, 'title', path, errors, true)
    checkRequiredString(b, 'binding', path, errors, true)
    if (!isRecord(b.inputs)) {
      errors.push(`${path}.inputs must be an object.`)
    }
  },
  fileUpload: (b, path, errors) => {
    checkRequiredString(b, 'title', path, errors, true)
    checkRequiredString(b, 'targetStateKey', path, errors, true)
  },
  decisionBar: (b, path, errors) => {
    checkRequiredString(b, 'policyId', path, errors, true)
  },
}

function checkTabsBlock(
  b: Record<string, unknown>,
  path: string,
  errors: string[],
  depth: number,
): void {
  if (!Array.isArray(b.tabs) || b.tabs.length === 0) {
    errors.push(`${path}.tabs must be a non-empty array of tab panes.`)
    return
  }
  const seenKeys = new Set<string>()
  b.tabs.forEach((pane, idx) => {
    const pPath = `${path}.tabs[${idx}]`
    if (!isRecord(pane)) {
      errors.push(`${pPath} must be an object.`)
      return
    }
    checkRequiredString(pane, 'key', pPath, errors)
    checkRequiredString(pane, 'label', pPath, errors, true)
    if (typeof pane.key === 'string' && pane.key.trim() !== '') {
      if (seenKeys.has(pane.key)) {
        errors.push(`${pPath}.key "${pane.key}" is duplicated inside ${path}.`)
      }
      seenKeys.add(pane.key)
    }
    checkContainerBlocks(pane.blocks, `${pPath}.blocks`, errors, depth)
  })
}

function checkBlock(block: unknown, path: string, errors: string[], depth = 0): void {
  if (depth > MAX_BLOCK_DEPTH) {
    errors.push(`${path} exceeds maximum nesting depth (${MAX_BLOCK_DEPTH}).`)
    return
  }
  if (!isRecord(block)) {
    errors.push(`${path} must be an object.`)
    return
  }
  checkRequiredString(block, 'id', path, errors)
  const kind = block.kind
  if (typeof kind !== 'string' || (!isLeafKind(kind) && !Object.hasOwn(BLOCK_VALIDATORS, kind))) {
    errors.push(`${path}.kind must be a supported StackBlock kind.`)
    return
  }
  if (isLeafKind(kind)) {
    LEAF_DEFS[kind].validate(block, path, errors)
    return
  }
  BLOCK_VALIDATORS[kind as BespokeKind](block, path, errors, depth)
}

/** Validates a single untrusted StackBlock tree and returns any structural errors. */
export function validateStackBlock(block: unknown, path = 'block'): readonly string[] {
  const errors: string[] = []
  validateStackBlockShape(block, path, errors)
  checkBlock(block, path, errors, 0)
  return errors
}

function checkCard(card: unknown, index: number, errors: string[]): void {
  const path = `cards[${index}]`
  if (!isRecord(card)) {
    errors.push(`${path} must be an object.`)
    return
  }
  if (typeof card.id !== 'string' || card.id.trim() === '') {
    errors.push(`${path}.id must be a non-empty string.`)
  }
  if (typeof card.title !== 'string' || card.title.trim() === '') {
    errors.push(`${path}.title must be a non-empty string.`)
  }
  if (card.onEnter !== undefined) {
    checkActionList(card.onEnter, `${path}.onEnter`, errors, 0)
  }
  if (!Array.isArray(card.blocks)) {
    errors.push(`${path}.blocks must be an array.`)
    return
  }
  card.blocks.forEach((block, blockIdx) =>
    checkBlock(block, `${path}.blocks[${blockIdx}]`, errors, 0),
  )
}

function checkDraftSpec(draft: unknown, errors: string[]): void {
  if (draft === undefined) {
    return
  }
  if (!isRecord(draft)) {
    errors.push('meta.draft must be an object.')
    return
  }
  if (!isNonEmptyStringArray(draft.keys)) {
    errors.push('meta.draft.keys must be a non-empty array of state keys.')
  }
  if (draft.resume !== undefined && draft.resume !== 'prompt' && draft.resume !== 'auto') {
    errors.push('meta.draft.resume must be "prompt" or "auto".')
  }
  if (draft.maxBytes !== undefined && (!isNonNegativeInt(draft.maxBytes) || draft.maxBytes === 0)) {
    errors.push('meta.draft.maxBytes must be a positive integer.')
  }
}

function checkMeta(meta: unknown, errors: string[]): void {
  if (!isRecord(meta)) {
    errors.push('meta must be an object with id and title.')
    return
  }
  if (typeof meta.id !== 'string' || meta.id.trim() === '') {
    errors.push('meta.id must be a non-empty string.')
  }
  if (typeof meta.title !== 'string' || meta.title.trim() === '') {
    errors.push('meta.title must be a non-empty string.')
  }
  checkDraftSpec(meta.draft, errors)
}

function checkOrchestrations(orchestrations: unknown, errors: string[]): void {
  if (!isRecord(orchestrations)) {
    errors.push('orchestrations must be an object.')
    return
  }
  for (const [key, entry] of Object.entries(orchestrations)) {
    checkBinding(key, entry, errors)
    if (isRecord(entry)) {
      const error = validateEvidence(entry, `orchestrations.${key}`, orchestrations)
      if (error !== undefined) {
        errors.push(error)
      }
    }
  }
}

function checkScripts(scripts: unknown, errors: string[]): void {
  if (scripts === undefined) {
    return
  }
  if (!isRecord(scripts)) {
    errors.push('scripts must be an object.')
    return
  }
  for (const [key, entry] of Object.entries(scripts)) {
    if (!isRecord(entry)) {
      errors.push(`scripts.${key} must be an object.`)
      continue
    }
    if (typeof entry.label !== 'string' || entry.label.trim() === '') {
      errors.push(`scripts.${key}.label must be a non-empty string.`)
    }
    if (typeof entry.code !== 'string' || entry.code.trim() === '') {
      errors.push(`scripts.${key}.code must be a non-empty string.`)
    }
  }
}

const VALID_TAG_DATA_TYPES = new Set(['string', 'number', 'boolean'])

function checkSingleTag(key: string, entry: unknown, errors: string[]): void {
  if (!isRecord(entry)) {
    errors.push(`tags.${key} must be an object.`)
    return
  }
  if (typeof entry.label !== 'string' || entry.label.trim() === '') {
    errors.push(`tags.${key}.label must be a non-empty string.`)
  }
  if (entry.mode !== 'read' && entry.mode !== 'write') {
    errors.push(`tags.${key}.mode must be "read" or "write".`)
  }
  if (
    entry.dataType !== undefined &&
    (typeof entry.dataType !== 'string' || !VALID_TAG_DATA_TYPES.has(entry.dataType))
  ) {
    errors.push(`tags.${key}.dataType must be "string", "number", or "boolean".`)
  }
}

const VALID_SIGNAL_SOURCES = new Set<SignalSourceKind>(['cafeone', 'opcua', 'gatewayStream'])

function checkApprovals(approvals: unknown, errors: string[]): void {
  if (approvals === undefined) {
    return
  }
  if (!isRecord(approvals)) {
    errors.push('approvals must be an object.')
    return
  }
  for (const [key, entry] of Object.entries(approvals)) {
    if (!isRecord(entry)) {
      errors.push(`approvals.${key} must be an object.`)
      continue
    }
    if (typeof entry.label !== 'string' || entry.label.trim() === '') {
      errors.push(`approvals.${key}.label must be a non-empty string.`)
    }
    if (!Array.isArray(entry.tiers) || entry.tiers.length === 0) {
      errors.push(`approvals.${key}.tiers must be a non-empty array.`)
    }
  }
}

function checkOptionalRecordField(
  step: Record<string, unknown>,
  field: string,
  path: string,
  errors: string[],
): void {
  if (step[field] !== undefined && !isRecord(step[field])) {
    errors.push(`${path}.${field} must be an object.`)
  }
}

function checkOptionalNumberField(
  step: Record<string, unknown>,
  field: string,
  path: string,
  errors: string[],
): void {
  const value = step[field]
  if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
    errors.push(`${path}.${field} must be a non-negative number.`)
  }
}

function checkRequiredStringArrayField(
  step: Record<string, unknown>,
  field: string,
  path: string,
  errors: string[],
): void {
  if (!isNonEmptyStringArray(step[field])) {
    errors.push(`${path}.${field} must be a non-empty array of strings.`)
  }
}

function checkTransactionStepOrchestration(
  step: Record<string, unknown>,
  path: string,
  errors: string[],
): void {
  checkRequiredString(step, 'binding', path, errors)
  if (!isRecord(step['inputs'])) {
    errors.push(`${path}.inputs must be an object.`)
  }
  checkOptionalRecordField(step, 'repeatingInputs', path, errors)
  checkOptionalNumberField(step, 'maxRows', path, errors)
  checkOptionalNumberField(step, 'maxBytes', path, errors)
}

function checkTransactionStepMediaUpload(
  step: Record<string, unknown>,
  path: string,
  errors: string[],
): void {
  checkRequiredString(step, 'structure', path, errors)
  if (!Array.isArray(step['keyInputs']) || step['keyInputs'].length === 0) {
    errors.push(`${path}.keyInputs must be a non-empty array.`)
  }
  checkRequiredString(step, 'filesStateKey', path, errors)
}

function checkTransactionStepForEach(
  step: Record<string, unknown>,
  path: string,
  errors: string[],
): void {
  checkRequiredString(step, 'rowsPath', path, errors)
  checkRequiredStringArrayField(step, 'itemKeyFields', path, errors)
  checkRequiredString(step, 'binding', path, errors)
  if (!isRecord(step['inputs'])) {
    errors.push(`${path}.inputs must be an object.`)
  }
  checkOptionalRecordField(step, 'repeatingInputs', path, errors)
  checkOptionalNumberField(step, 'maxItems', path, errors)
  checkOptionalNumberField(step, 'maxRows', path, errors)
  checkOptionalNumberField(step, 'maxBytes', path, errors)
}

function checkTransactionStepPrintLabel(
  step: Record<string, unknown>,
  path: string,
  errors: string[],
): void {
  checkRequiredString(step, 'zplTemplate', path, errors)
}

function checkTransactionStepFreshness(
  step: Record<string, unknown>,
  path: string,
  errors: string[],
): void {
  checkRequiredString(step, 'binding', path, errors)
  if (!isRecord(step['inputs'])) {
    errors.push(`${path}.inputs must be an object.`)
  }
  checkRequiredString(step, 'stagedRowsPath', path, errors)
  checkRequiredStringArrayField(step, 'keys', path, errors)
}

const TRANSACTION_STEP_VALIDATORS: Readonly<
  Record<
    TransactionStepSpec['kind'],
    (step: Record<string, unknown>, path: string, errors: string[]) => void
  >
> = {
  orchestration: checkTransactionStepOrchestration,
  mediaUpload: checkTransactionStepMediaUpload,
  forEach: checkTransactionStepForEach,
  printLabel: checkTransactionStepPrintLabel,
  freshness: checkTransactionStepFreshness,
}

function checkTransactionStep(step: unknown, path: string, errors: string[]): void {
  if (!isRecord(step)) {
    errors.push(`${path} must be an object.`)
    return
  }
  checkRequiredString(step, 'id', path, errors)
  checkRequiredString(step, 'label', path, errors)
  const kind = step['kind']
  if (typeof kind !== 'string' || !Object.hasOwn(TRANSACTION_STEP_VALIDATORS, kind)) {
    errors.push(`${path}.kind must be a supported transaction step kind.`)
    return
  }
  TRANSACTION_STEP_VALIDATORS[kind as TransactionStepSpec['kind']](step, path, errors)
}

function checkTransactions(transactions: unknown, errors: string[]): void {
  if (transactions === undefined) {
    return
  }
  if (!isRecord(transactions)) {
    errors.push('transactions must be an object.')
    return
  }
  for (const [key, entry] of Object.entries(transactions)) {
    if (!isRecord(entry)) {
      errors.push(`transactions.${key} must be an object.`)
      continue
    }
    if (typeof entry.label !== 'string' || entry.label.trim() === '') {
      errors.push(`transactions.${key}.label must be a non-empty string.`)
    }
    if (!Array.isArray(entry.steps) || entry.steps.length === 0) {
      errors.push(`transactions.${key}.steps must be a non-empty array.`)
      continue
    }
    entry.steps.forEach((step, index) =>
      checkTransactionStep(step, `transactions.${key}.steps[${index}]`, errors),
    )
  }
}

function checkResources(resources: unknown, errors: string[]): void {
  if (resources === undefined) {
    return
  }
  if (!isRecord(resources)) {
    errors.push('resources must be an object.')
    return
  }
  for (const [key, entry] of Object.entries(resources)) {
    if (!isRecord(entry)) {
      errors.push(`resources.${key} must be an object.`)
      continue
    }
    const hasBinding = typeof entry.binding === 'string' && entry.binding.trim() !== ''
    const hasMo =
      isRecord(entry.mediaObject) &&
      typeof entry.mediaObject.structure === 'string' &&
      entry.mediaObject.structure.trim() !== ''
    if (!hasBinding && !hasMo) {
      errors.push(`resources.${key} must declare either a binding or a mediaObject structure.`)
    }
  }
}

function checkSignals(signals: unknown, errors: string[]): void {
  if (signals === undefined) {
    return
  }
  if (!isRecord(signals)) {
    errors.push('signals must be an object.')
    return
  }
  for (const [key, entry] of Object.entries(signals)) {
    if (!isRecord(entry)) {
      errors.push(`signals.${key} must be an object.`)
      continue
    }
    if (typeof entry.label !== 'string' || entry.label.trim() === '') {
      errors.push(`signals.${key}.label must be a non-empty string.`)
    }
    if (
      typeof entry.source !== 'string' ||
      !VALID_SIGNAL_SOURCES.has(entry.source as SignalSourceKind)
    ) {
      errors.push(`signals.${key}.source must be "cafeone", "opcua", or "gatewayStream".`)
    }
  }
}

function checkTags(tags: unknown, errors: string[]): void {
  if (tags === undefined) {
    return
  }
  if (!isRecord(tags)) {
    errors.push('tags must be an object.')
    return
  }
  for (const [key, entry] of Object.entries(tags)) {
    checkSingleTag(key, entry, errors)
  }
}

function checkDerived(derived: unknown, errors: string[]): void {
  if (derived === undefined) {
    return
  }
  if (!isRecord(derived)) {
    errors.push('derived must be an object of named expressions.')
    return
  }
  for (const [key, expr] of Object.entries(derived)) {
    if (key.trim() === '') {
      errors.push('derived keys must be non-empty strings.')
    }
    if (expr === undefined) {
      errors.push(`derived.${key} must define an expression.`)
    }
  }
}

export type ParseStackResult =
  | { readonly ok: true; readonly spec: StackSpec }
  | { readonly ok: false; readonly errors: readonly string[] }

/** Validates untrusted JSON at the boundary before rendering or linting a StackSpec. */
export function parseStackSpec(raw: unknown): ParseStackResult {
  const errors: string[] = []
  if (!isRecord(raw)) {
    return { ok: false, errors: ['Stack specification must be a JSON object.'] }
  }
  validateStackSpecShape(raw, errors)
  if (raw.version !== 1) {
    errors.push('Stack specification version must be 1.')
  }
  checkMeta(raw.meta, errors)
  checkOrchestrations(raw.orchestrations, errors)
  checkApprovals(raw.approvals, errors)
  checkTransactions(raw.transactions, errors)
  checkResources(raw.resources, errors)
  checkSignals(raw.signals, errors)
  checkTags(raw.tags, errors)
  checkScripts(raw.scripts, errors)
  checkDerived(raw.derived, errors)
  if (!isRecord(raw.initialState)) {
    errors.push('initialState must be an object.')
  }
  if (typeof raw.initialCard !== 'string' || raw.initialCard.trim() === '') {
    errors.push('initialCard must be a non-empty string.')
  }
  if (!Array.isArray(raw.cards) || raw.cards.length === 0) {
    errors.push('cards must be a non-empty array.')
  } else {
    raw.cards.forEach((card, index) => checkCard(card, index, errors))
  }
  return errors.length === 0
    ? { ok: true, spec: raw as unknown as StackSpec }
    : { ok: false, errors }
}
