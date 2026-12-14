import type { DiscoveredOrchestration } from '@tamesystems/rondo-host'

import {
  buildFactsBlockFromDetected,
  humanizeColumnKey,
  inferColumnFormat,
  toDetectedTableColumns,
  type DetectedColumn,
  type DetectedReplyShape,
} from './reply-inspect.ts'
import type {
  BindingExpr,
  FormFieldSpec,
  OrchestrationBinding,
  OrchestrationBindingBase,
  OrchestrationMode,
  StackBlock,
  StackSpec,
  TableColumnSpec,
} from './spec.ts'

// Generates a runnable, preflight-clean starter StackSpec from any orchestration descriptor
// (whether discovered via `/discover.ais` or typed manually by a Business Analyst).

export interface StarterStackOptions {
  readonly mode?: OrchestrationMode | undefined
  readonly title?: string | undefined
}

function humanizeName(name: string): string {
  return name
    .replaceAll(/[_-]+/g, ' ')
    .replaceAll(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
}

function slugify(name: string): string {
  const clean = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-|-$/g, '')
  return clean === '' ? 'stack' : clean
}

function inferInputFormat(format: string | undefined): 'inputs' | 'generic' {
  return format?.toLowerCase() === 'generic' ? 'generic' : 'inputs'
}

function inferFieldKindFromJdeType(type: string, name: string): FormFieldSpec['kind'] {
  const lowerType = type.trim().toLowerCase()
  const lowerName = name.trim().toLowerCase()
  if (lowerType.includes('date') || /(?:^|_)(?:date|dt|trdj|drqj|ivd|dgl)$/.test(lowerName)) {
    return 'date'
  }
  if (lowerType === 'boolean' || lowerType === 'bool') {
    return 'switch'
  }
  const isIdentifier = /(?:^|_)(?:mcu|branch|doco|order|an8|address|num|number|id|code|item)$/.test(
    lowerName,
  )
  if (
    !isIdentifier &&
    (lowerType.includes('num') ||
      lowerType.includes('int') ||
      lowerType.includes('dec') ||
      lowerType.includes('float'))
  ) {
    return 'number'
  }
  return 'text'
}

function buildStarterNoticeBlocks(orchestration: DiscoveredOrchestration): StackBlock[] {
  const notices: StackBlock[] = []
  if (orchestration.containsContinueOnError === true) {
    notices.push({
      kind: 'banner',
      id: 'continue-on-error-note',
      tone: 'warning',
      title: 'This orchestration uses Continue on Error',
      message:
        'EnterpriseOne can return HTTP 200 with a warning even when an inner step fails. Review the response status carefully before assuming all changes succeeded.',
    })
  }
  if (orchestration.fileInputs === true || orchestration.fileOutputs === true) {
    const parts: string[] = []
    if (orchestration.fileInputs === true) {
      parts.push(
        orchestration.fileInputsRequired === true
          ? 'requires an uploaded file input'
          : 'accepts optional file uploads',
      )
    }
    if (orchestration.fileOutputs === true) {
      parts.push('returns downloadable file outputs')
    }
    notices.push({
      kind: 'banner',
      id: 'file-transfer-note',
      tone: 'info',
      title: 'File transfer orchestration',
      message: `EnterpriseOne reports this orchestration ${parts.join(' and ')}.`,
    })
  }
  return notices
}

function buildStarterOutputBlocks(orchestration: DiscoveredOrchestration): StackBlock[] {
  const outputs = orchestration.outputs ?? []
  if (outputs.length === 0) {
    return []
  }
  return [
    {
      kind: 'facts',
      id: 'discovered-outputs',
      title: 'Orchestration outputs',
      items: outputs.slice(0, 8).map((out) => ({
        label: humanizeName(out.name),
        value: { $state: `lastResult.${out.name}` },
      })),
      visible: { op: 'nonEmpty', value: { $state: 'lastResult' } },
    },
  ]
}

function buildStarterBinding(
  orchestration: DiscoveredOrchestration,
  title: string,
  mode: OrchestrationMode,
): OrchestrationBinding {
  const extra: Record<string, unknown> = {}
  if (orchestration.inputs.length > 0) {
    extra.declaredInputs = orchestration.inputs.map((inp) => ({
      name: inp.name,
      type: inp.type,
      ...(inp.required === undefined ? {} : { required: inp.required }),
    }))
  }
  if (orchestration.outputs && orchestration.outputs.length > 0) {
    extra.declaredOutputs = orchestration.outputs.map((out) => ({
      name: out.name,
      ...(out.type === undefined ? {} : { type: out.type }),
    }))
  }
  for (const flag of [
    'containsContinueOnError',
    'fileInputs',
    'fileInputsRequired',
    'fileOutputs',
  ] as const) {
    if (orchestration[flag] !== undefined) {
      extra[flag] = orchestration[flag]
    }
  }
  if (mode === 'mutation') {
    extra.confirmTitle = `Run ${title}?`
    extra.confirmMessage = `This calls ${orchestration.name} in JD Edwards EnterpriseOne as your signed-in user.`
    extra.confirmActionLabel = `Run ${title}`
  }
  const base: OrchestrationBindingBase = {
    name: orchestration.name,
    label: title,
    inputFormat: inferInputFormat(orchestration.inputFormat),
    ...(extra as Partial<OrchestrationBindingBase>),
  }
  return mode === 'query' ? { ...base, mode: 'query' } : { ...base, mode: 'mutation' }
}

/** Builds a 1-card interactive Stack for any JDE orchestration, ready to run or customize. */
export function createStarterStack(
  orchestration: DiscoveredOrchestration,
  options: StarterStackOptions = {},
): StackSpec {
  const mode: OrchestrationMode = options.mode ?? 'mutation'
  const title = options.title?.trim() || humanizeName(orchestration.name)
  const initialState: Record<string, unknown> = { lastResult: undefined }
  const inputBindings: Record<string, BindingExpr> = {}
  const fields: FormFieldSpec[] = orchestration.inputs.map((input, index) => {
    const key = `input_${index}_${input.name}`
    const kind = inferFieldKindFromJdeType(input.type, input.name)
    initialState[key] = kind === 'switch' ? false : ''
    inputBindings[input.name] = { $state: key }
    return {
      id: `field-${index}`,
      kind,
      label: humanizeName(input.name),
      stateKey: key,
      ...(input.required === true ? { required: true } : {}),
    }
  })

  return {
    version: 1,
    meta: {
      id: slugify(orchestration.name),
      title,
      subtitle: orchestration.name,
      description:
        orchestration.description ||
        `Run ${orchestration.name} in JD Edwards EnterpriseOne and inspect the response.`,
    },
    orchestrations: {
      main: buildStarterBinding(orchestration, title, mode),
    },
    initialState,
    initialCard: 'run',
    cards: [
      {
        id: 'run',
        title,
        description:
          orchestration.description ||
          'Enter the orchestration inputs below, then submit to EnterpriseOne.',
        blocks: [
          ...buildStarterNoticeBlocks(orchestration),
          {
            kind: 'section',
            id: 'inputs-section',
            title: 'Orchestration inputs',
            step: 1,
            blocks: [
              {
                kind: 'form',
                id: 'inputs-form',
                columns: fields.length > 1 ? 2 : 1,
                fields,
                actions: [
                  {
                    id: 'submit-orch',
                    label: mode === 'query' ? `Search ${title}` : `Send ${title}`,
                    variant: 'primary',
                    actions: [
                      {
                        type: 'callOrchestration',
                        binding: 'main',
                        inputs: inputBindings,
                        targetStateKey: 'lastResult',
                        confirm: mode === 'mutation',
                      },
                    ],
                  },
                  {
                    id: 'clear-form',
                    label: 'Reset inputs',
                    variant: 'secondary',
                    actions: [{ type: 'resetState' }],
                  },
                ],
              },
            ],
          },
          ...buildStarterOutputBlocks(orchestration),
          {
            kind: 'rawResponse',
            id: 'raw-reply',
            label: 'Raw EnterpriseOne response',
            valuePath: 'lastResult',
            visible: { op: 'nonEmpty', value: { $state: 'lastResult' } },
          },
        ],
      },
    ],
  }
}

export interface MasterDetailFromReplyOptions {
  readonly title?: string | undefined
  readonly lookupName: string
  readonly lookupInputs?: readonly { readonly name: string; readonly type?: string }[] | undefined
  readonly replyShape: DetectedReplyShape
  readonly mutationName?: string | undefined
  readonly mutationLabel?: string | undefined
  readonly mutationInputs?: readonly { readonly name: string; readonly type?: string }[] | undefined
}

const AUDIT_COLUMN_RE = /(?:^|_)(?:USER|PID|JOBN|UPMJ|UPMT|TDAY|TORG|MKEY|ENTJ)(?:$|_)/i

function selectDefaultColumns(columns: readonly DetectedColumn[]): readonly DetectedColumn[] {
  const business = columns.filter((col) => !AUDIT_COLUMN_RE.test(col.key))
  const chosen = business.length > 0 ? business : columns
  return chosen.slice(0, 8)
}

function buildSearchFormFields(
  inputs: readonly { readonly name: string; readonly type?: string }[],
  initialState: Record<string, unknown>,
  inputBindings: Record<string, BindingExpr>,
): FormFieldSpec[] {
  return inputs.map((input, idx) => {
    const stateKey = `filter_${idx}_${slugify(input.name).replaceAll('-', '_')}`
    const kind = inferFieldKindFromJdeType(input.type ?? 'String', input.name)
    initialState[stateKey] = kind === 'switch' ? false : ''
    inputBindings[input.name] = { $state: stateKey }
    return {
      id: `filter-${idx}`,
      kind,
      label: humanizeName(input.name),
      stateKey,
    }
  })
}

function buildDetailActionBlock(
  options: MasterDetailFromReplyOptions,
  columns: readonly DetectedColumn[],
  initialState: Record<string, unknown>,
): { readonly binding?: OrchestrationBinding; readonly block?: StackBlock } {
  const mutName = options.mutationName?.trim() ?? ''
  if (mutName === '') {
    return {}
  }
  const mutLabel = options.mutationLabel?.trim() || humanizeName(mutName)
  const mutInputs = options.mutationInputs ?? []
  const bindings: Record<string, BindingExpr> = {}
  const fields: FormFieldSpec[] = []
  for (const [idx, inp] of mutInputs.entries()) {
    const matchedCol = columns.find(
      (col) =>
        col.key.toLowerCase() === inp.name.toLowerCase() ||
        col.label.toLowerCase() === humanizeName(inp.name).toLowerCase(),
    )
    if (matchedCol) {
      bindings[inp.name] = { $state: `selectedRecord.${matchedCol.key}` }
    } else {
      const stateKey = `action_${idx}_${slugify(inp.name).replaceAll('-', '_')}`
      initialState[stateKey] = ''
      bindings[inp.name] = { $state: stateKey }
      fields.push({
        id: `action-field-${idx}`,
        kind: inferFieldKindFromJdeType(inp.type ?? 'String', inp.name),
        label: humanizeName(inp.name),
        stateKey,
      })
    }
  }
  const binding: OrchestrationBinding = {
    name: mutName,
    label: mutLabel,
    mode: 'mutation',
    inputFormat: 'inputs',
    ...(mutInputs.length > 0
      ? { declaredInputs: mutInputs.map((i) => ({ name: i.name, type: i.type ?? 'String' })) }
      : {}),
    confirmTitle: `Run ${mutLabel}?`,
    confirmMessage: `EnterpriseOne will run ${mutName} using your signed-in user ID.`,
    confirmActionLabel: mutLabel,
  }
  const block: StackBlock = {
    kind: 'section',
    id: 'detail-action-section',
    title: mutLabel,
    blocks: [
      {
        kind: 'form',
        id: 'detail-action-form',
        columns: fields.length > 1 ? 2 : 1,
        fields,
        actions: [
          {
            id: 'run-detail-mutation',
            label: mutLabel,
            variant: 'primary',
            actions: [
              {
                type: 'callOrchestration',
                binding: 'updateRecord',
                inputs: bindings,
                targetStateKey: 'actionReply',
                confirm: true,
              },
            ],
          },
          {
            id: 'back-to-results',
            label: 'Back to list',
            variant: 'secondary',
            actions: [{ type: 'navigate', cardId: 'browse' }],
          },
        ],
      },
    ],
  }
  return { binding, block }
}

function buildMasterDetailMetrics(columns: readonly DetectedColumn[]): StackBlock {
  const numericCol = columns.find((col) => col.format === 'currency' || col.format === 'number')
  return {
    kind: 'metrics',
    id: 'summary-metrics',
    items: [
      { id: 'metric-count', label: 'Matching records', rowsPath: 'records', aggregate: 'count' },
      ...(numericCol
        ? [
            {
              id: 'metric-sum',
              label: `Total ${numericCol.label}`,
              rowsPath: 'records',
              aggregate: 'sum' as const,
              fieldKey: numericCol.key,
              format: numericCol.format,
            },
          ]
        : []),
    ],
  }
}

function buildBrowseCardBlocks(
  title: string,
  searchFields: readonly FormFieldSpec[],
  columns: readonly DetectedColumn[],
  filterAction: {
    readonly type: 'callOrchestration'
    readonly binding: string
    readonly inputs: Readonly<Record<string, BindingExpr>>
    readonly targetStateKey: string
  },
): StackBlock[] {
  return [
    ...(searchFields.length > 0
      ? [
          {
            kind: 'section' as const,
            id: 'search-section',
            title: 'Search criteria',
            step: 1,
            blocks: [
              {
                kind: 'form' as const,
                id: 'search-form',
                columns: (searchFields.length > 1 ? 2 : 1) as 1 | 2,
                fields: [...searchFields],
                actions: [
                  {
                    id: 'run-search',
                    label: `Load ${title}`,
                    variant: 'primary' as const,
                    actions: [filterAction],
                  },
                ],
              },
            ],
          },
        ]
      : []),
    buildMasterDetailMetrics(columns),
    {
      kind: 'table',
      id: 'results-table',
      title: `${title} results`,
      rowsPath: 'records',
      columns: toDetectedTableColumns(columns),
      selectStateKey: 'selectedRecord',
      rowActionLabel: 'Review',
      rowActions: [{ type: 'navigate', cardId: 'detail', presentation: 'drawer' }],
      searchable: true,
      sortable: true,
      exportable: true,
    },
  ]
}

/** Builds a complete 2-card Master-Detail Stack directly from a live or pasted AIS reply. */
export function buildMasterDetailStackFromReply(options: MasterDetailFromReplyOptions): StackSpec {
  const lookupName = options.lookupName.trim()
  const title = options.title?.trim() || humanizeName(lookupName)
  const columns = selectDefaultColumns(options.replyShape.columns)
  const initialState: Record<string, unknown> = {
    records: [],
    selectedRecord: undefined,
    actionReply: undefined,
  }
  const lookupInputBindings: Record<string, BindingExpr> = {}
  const searchFields = buildSearchFormFields(
    options.lookupInputs ?? [],
    initialState,
    lookupInputBindings,
  )
  const detailMutation = buildDetailActionBlock(options, columns, initialState)
  const orchestrations: Record<string, OrchestrationBinding> = {
    searchRecords: {
      name: lookupName,
      label: `Search ${title}`,
      mode: 'query',
      inputFormat: 'inputs',
      ...(options.replyShape.resultPath ? { resultPath: options.replyShape.resultPath } : {}),
      ...(options.lookupInputs && options.lookupInputs.length > 0
        ? {
            declaredInputs: options.lookupInputs.map((i) => ({
              name: i.name,
              type: i.type ?? 'String',
            })),
          }
        : {}),
    },
    ...(detailMutation.binding ? { updateRecord: detailMutation.binding } : {}),
  }
  const filterAction = {
    type: 'callOrchestration' as const,
    binding: 'searchRecords',
    inputs: lookupInputBindings,
    targetStateKey: 'records',
  }
  const detailBlocks: StackBlock[] = [
    buildFactsBlockFromDetected({
      id: 'detail-facts',
      title: 'Selected record details',
      statePrefix: 'selectedRecord',
      columns,
    }),
    ...(detailMutation.block ? [detailMutation.block] : []),
    {
      kind: 'rawResponse',
      id: 'detail-raw-reply',
      label: 'EnterpriseOne reply',
      valuePath: 'actionReply',
      visible: { op: 'nonEmpty', value: { $state: 'actionReply' } },
    },
  ]
  return {
    version: 1,
    meta: {
      id: slugify(title),
      title,
      subtitle: lookupName,
      description: `Search and review ${title} records from JD Edwards EnterpriseOne.`,
      printable: true,
    },
    orchestrations,
    initialState,
    initialCard: 'browse',
    cards: [
      {
        id: 'browse',
        title,
        description: 'Filter matching JD Edwards records and open any row to inspect details.',
        onEnter: [filterAction],
        blocks: buildBrowseCardBlocks(title, searchFields, columns, filterAction),
      },
      {
        id: 'detail',
        title: 'Record Details',
        description: 'Review the selected JD Edwards record.',
        guard: {
          allow: { op: 'nonEmpty', value: { $state: 'selectedRecord' } },
          message: 'Select a row first to inspect its details.',
        },
        blocks: detailBlocks,
      },
    ],
  }
}

export interface SpreadsheetStackOptions {
  readonly filename: string
  readonly headers: readonly string[]
  readonly sampleRows: readonly Readonly<Record<string, unknown>>[]
  readonly title?: string | undefined
  readonly mutationName?: string | undefined
}

function buildColumnsFromSpreadsheet(
  headers: readonly string[],
  sampleRows: readonly Readonly<Record<string, unknown>>[],
): TableColumnSpec[] {
  return headers.slice(0, 12).map((header, idx) => {
    const samples = sampleRows.map((row) => row[header])
    const fmt = inferColumnFormat(header, samples)
    const isNumeric = fmt === 'number' || fmt === 'currency' || fmt === 'percent'
    return {
      key: header,
      label: humanizeColumnKey(header),
      ...(fmt !== 'text' ? { format: fmt } : {}),
      ...(isNumeric ? { summary: 'sum' as const } : {}),
      editable: true,
      editType: isNumeric ? ('number' as const) : ('text' as const),
      ...(idx === 0 ? { required: true } : {}),
    }
  })
}

/** Auto-generates a runnable Spreadsheet Upload + Editable Validation Grid + Bulk Submit Stack from any CSV/Excel file. */
export function buildSpreadsheetUploadStack(options: SpreadsheetStackOptions): StackSpec {
  const cleanFile =
    options.filename.replace(/\.(?:csv|xlsx|xls)$/i, '').trim() || 'Spreadsheet Upload'
  const title = options.title?.trim() || humanizeName(cleanFile)
  const mutationName = options.mutationName?.trim() || 'ORCH_BATCH_UPLOAD_ROW'
  const headers = options.headers.filter((h) => h.trim() !== '')
  const columns = buildColumnsFromSpreadsheet(headers, options.sampleRows)
  const bulkInputs: Record<string, BindingExpr> = {}
  for (const col of columns) {
    bulkInputs[col.key] = { $item: col.key }
  }
  return {
    version: 1,
    meta: {
      id: slugify(`${title}-upload`),
      title,
      subtitle: `Upload, validate, edit, and submit ${headers.length} columns to EnterpriseOne`,
      description: `Generated from ${options.filename}. Upload a CSV or Excel workbook, fix any highlighted cells, and submit selected rows in a tracked batch.`,
      printable: true,
    },
    orchestrations: {
      submitRow: {
        name: mutationName,
        label: `Submit ${title} row`,
        mode: 'mutation',
        inputFormat: 'inputs',
        declaredInputs: columns.map((c) => ({ name: c.key, type: 'String' })),
        confirmTitle: `Submit selected ${title} rows?`,
        confirmMessage: `EnterpriseOne will run ${mutationName} for each selected row with crash recovery enabled.`,
        confirmActionLabel: 'Submit batch',
      },
    },
    initialState: {
      uploadedRows: options.sampleRows.slice(0, 5),
    },
    initialCard: 'upload',
    cards: [
      {
        id: 'upload',
        title: `${title} Upload`,
        description:
          'Drop a CSV or Excel file, review or paste edits directly in the grid, then submit checked rows.',
        blocks: [
          {
            kind: 'fileUpload',
            id: 'file-drop',
            title: `Upload ${title} spreadsheet`,
            description: 'Supports .xlsx and .csv files with automatic column mapping.',
            targetStateKey: 'uploadedRows',
            requiredColumns: headers.slice(0, 12),
            maxRows: 500,
          },
          {
            kind: 'table',
            id: 'preview-grid',
            title: `${title} rows`,
            rowsPath: 'uploadedRows',
            columns,
            allowAddRow: true,
            allowDeleteRow: true,
            bulkAction: {
              label: 'Submit selected rows',
              binding: 'submitRow',
              inputs: bulkInputs,
              confirm: true,
            },
          },
        ],
      },
    ],
  }
}
