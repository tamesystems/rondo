// Single declarative source for the StackSpec runtime shape validator and exported JSON Schema.
// Leaf block definitions contribute their property schemas from `LEAF_DEFS`.

import { LEAF_DEFS, type BespokeKind, type LeafKind } from './leaves/index.ts'
import {
  generateJsonSchema,
  validateAgainstSchema,
  validateNodeAgainstDoc,
  type SpecSchemaDoc,
  type SpecSchemaNode,
  type SpecSchemaScalar,
} from './spec-schema-dsl.ts'

const any: SpecSchemaNode = { kind: 'any' }
const str: SpecSchemaNode = { kind: 'string' }
const nstr: SpecSchemaNode = { kind: 'string', nonEmpty: true }
const num: SpecSchemaNode = { kind: 'number' }
const bool: SpecSchemaNode = { kind: 'boolean' }
const nul: SpecSchemaNode = { kind: 'null' }

function lit(value: SpecSchemaScalar): SpecSchemaNode {
  return { kind: 'literal', value }
}

function en(...values: readonly (string | number)[]): SpecSchemaNode {
  return { kind: 'enum', values }
}

function arr(items: SpecSchemaNode, minItems?: number): SpecSchemaNode {
  return { kind: 'array', items, ...(minItems === undefined ? {} : { minItems }) }
}

function rec(values: SpecSchemaNode): SpecSchemaNode {
  return { kind: 'record', values }
}

function obj(
  properties: Readonly<Record<string, SpecSchemaNode>>,
  required: readonly string[] = [],
): SpecSchemaNode {
  return { kind: 'object', properties, required }
}

function ref(name: string): SpecSchemaNode {
  return { kind: 'ref', name }
}

function union(variants: readonly SpecSchemaNode[]): SpecSchemaNode {
  return { kind: 'union', variants }
}

function tagged(
  variants: readonly { readonly tag: string; readonly schema: SpecSchemaNode }[],
): SpecSchemaNode {
  return { kind: 'tagged', variants }
}

function discriminated(
  key: string,
  variants: readonly {
    readonly values: readonly (string | number)[]
    readonly schema: SpecSchemaNode
  }[],
): SpecSchemaNode {
  return { kind: 'discriminated', key, variants }
}

const literalValue = union([str, num, bool, nul])
const stringArray = arr(str)
const nonEmptyStringArray = arr(nstr, 1)
const bindingRecord = rec(ref('BindingExpr'))
const predicateRef = ref('PredicateExpr')
const actionArray = arr(ref('StackAction'))
const blockArray = arr(ref('StackBlock'))
const inlineBlockArray = arr({ kind: 'ref', name: 'StackBlock', inline: true })
const badgeTone = en('success', 'danger', 'warning', 'neutral', 'info')
const columnFormat = en('text', 'currency', 'number', 'percent', 'date', 'jdeJulian')
const dataType = en('string', 'number', 'boolean')

const mediaObjectSchema = obj(
  {
    structure: nstr,
    keyInputs: arr(ref('BindingExpr')),
  },
  ['structure', 'keyInputs'],
)

const compareFieldExpectation = obj({
  field: nstr,
  stagedField: str,
  mode: en('eq', 'lte', 'gte', 'delta', 'decreasedBy'),
  tolerance: num,
})

const reconcileMatchSpec = obj(
  {
    keys: nonEmptyStringArray,
    expect: arr(compareFieldExpectation),
    attemptedRowsKey: str,
  },
  ['keys'],
)

const reconcileBindingSpec = obj({
  bindingKey: nstr,
  inputs: bindingRecord,
  summaryTemplate: str,
  targetStateKey: str,
  baselineRowsPath: str,
  match: reconcileMatchSpec,
})

const offlineCacheSpec = obj(
  {
    ttlSeconds: num,
    maxBytes: num,
  },
  ['ttlSeconds'],
)

const dataServiceQuerySpec = obj(
  {
    targetName: nstr,
    targetType: en('table', 'view'),
    maxPageSize: num,
    returnControlIDs: str,
    matchType: en('MATCH_ALL', 'MATCH_ANY'),
    queryConditions: arr(
      obj(
        {
          field: nstr,
          operator: en('EQUAL', 'NOT_EQUAL', 'GREATER', 'LESS', 'STR_CONTAIN', 'CONTAINS', 'LIST'),
          valueInput: nstr,
          defaultValue: str,
        },
        ['field', 'operator', 'valueInput'],
      ),
    ),
    orderBy: arr(
      obj(
        {
          field: nstr,
          direction: en('ASC', 'DESC'),
        },
        ['field', 'direction'],
      ),
    ),
  },
  ['targetName', 'targetType'],
)

const formServiceBaseProperties: Readonly<Record<string, SpecSchemaNode>> = {
  formName: nstr,
  version: str,
  controlMap: rec(str),
  returnControlIDs: str,
  maxPageSize: num,
}

const formServiceBindingSpec = obj(
  {
    ...formServiceBaseProperties,
    formServiceAction: en('R', 'C', 'U', 'D'),
    submitControlId: str,
  },
  ['formName', 'formServiceAction'],
)

const queryFormServiceBindingSpec = obj(
  {
    ...formServiceBaseProperties,
    formServiceAction: lit('R'),
  },
  ['formName', 'formServiceAction'],
)

const bindingTouchesSpec = obj({
  program: nstr,
  reads: arr(nstr),
  writes: arr(nstr),
})

const orchestrationBaseProperties: Readonly<Record<string, SpecSchemaNode>> = {
  name: nstr,
  label: nstr,
  inputFormat: en('inputs', 'generic', 'repeating'),
  touches: bindingTouchesSpec,
  declaredInputs: arr(
    obj(
      {
        name: nstr,
        type: str,
        required: bool,
      },
      ['name'],
    ),
  ),
  declaredOutputs: arr(
    obj(
      {
        name: nstr,
        type: str,
      },
      ['name'],
    ),
  ),
  containsContinueOnError: bool,
  fileInputs: bool,
  fileInputsRequired: bool,
  fileOutputs: bool,
  resultPath: str,
  detailName: str,
  maxRepeatingRows: num,
  maxPayloadBytes: num,
  confirmTitle: str,
  confirmMessage: str,
  confirmActionLabel: str,
}

const queryBinding = obj(
  {
    ...orchestrationBaseProperties,
    mode: lit('query'),
    dataService: dataServiceQuerySpec,
    formService: queryFormServiceBindingSpec,
    cacheOffline: offlineCacheSpec,
  },
  ['name', 'label', 'mode', 'inputFormat'],
)

const evidenceFields = {
  requiredKeys: nonEmptyStringArray,
  expectFields: rec(literalValue),
  requireReadback: lit(true),
}

const mutationBinding = obj(
  {
    ...orchestrationBaseProperties,
    mode: lit('mutation'),
    formService: formServiceBindingSpec,
    confirmationEvidence: union([
      obj(
        {
          ...evidenceFields,
          minAffectedRows: { kind: 'number', integer: true, minimum: 1 },
          affectedRowsPath: nstr,
        },
        ['minAffectedRows'],
      ),
      ...Object.keys(evidenceFields).map((key) => obj(evidenceFields, [key])),
    ]),
    reconcileBinding: reconcileBindingSpec,
    offlineQueueable: bool,
  },
  ['name', 'label', 'mode', 'inputFormat'],
)

const orchestrationBinding = discriminated('mode', [
  { values: ['query'], schema: queryBinding },
  { values: ['mutation'], schema: mutationBinding },
])

const todayExprSpec = obj({
  offsetDays: num,
  format: en('iso', 'jdeJulian'),
})

const userBindingField = en(
  'userId',
  'userName',
  'environment',
  'role',
  'addressNumber',
  'locale',
  'dateFormat',
  'decimalFormat',
  'timeZone',
  'servicePack',
  'branchPlant',
)

const bindingExpr: SpecSchemaNode = union([
  tagged([
    { tag: '$state', schema: obj({ $state: str }, ['$state']) },
    { tag: '$user', schema: obj({ $user: userBindingField }, ['$user']) },
    { tag: '$item', schema: obj({ $item: str }, ['$item']) },
    { tag: '$template', schema: obj({ $template: str }, ['$template']) },
    {
      tag: '$count',
      schema: obj(
        {
          $count: union([
            obj(
              {
                from: str,
                where: predicateRef,
              },
              ['from'],
            ),
            str,
          ]),
        },
        ['$count'],
      ),
    },
    {
      tag: '$sum',
      schema: obj(
        {
          $sum: obj(
            {
              from: str,
              field: str,
              where: predicateRef,
            },
            ['from', 'field'],
          ),
        },
        ['$sum'],
      ),
    },
    {
      tag: '$find',
      schema: obj(
        {
          $find: obj(
            {
              from: str,
              where: predicateRef,
              field: str,
            },
            ['from', 'where'],
          ),
        },
        ['$find'],
      ),
    },
    {
      tag: '$math',
      schema: obj(
        {
          $math: obj(
            {
              op: en('add', 'sub', 'mul', 'div'),
              left: ref('BindingExpr'),
              right: ref('BindingExpr'),
            },
            ['op', 'left', 'right'],
          ),
        },
        ['$math'],
      ),
    },
    { tag: '$derived', schema: obj({ $derived: str }, ['$derived']) },
    { tag: '$today', schema: obj({ $today: todayExprSpec }, ['$today']) },
    { tag: '$tag', schema: obj({ $tag: str }, ['$tag']) },
    { tag: '$tagQuality', schema: obj({ $tagQuality: str }, ['$tagQuality']) },
    { tag: '$step', schema: obj({ $step: str }, ['$step']) },
    {
      tag: '$cond',
      schema: obj(
        {
          $cond: predicateRef,
          whenTrue: ref('BindingExpr'),
          whenFalse: ref('BindingExpr'),
        },
        ['$cond', 'whenTrue', 'whenFalse'],
      ),
    },
  ]),
  literalValue,
])

const binaryPredicateOps = [
  'eq',
  'ne',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'startsWith',
  'endsWith',
] as const

const predicateExpr: SpecSchemaNode = discriminated('op', [
  {
    values: binaryPredicateOps,
    schema: obj(
      {
        op: en(...binaryPredicateOps),
        left: ref('BindingExpr'),
        right: ref('BindingExpr'),
      },
      ['op', 'left', 'right'],
    ),
  },
  {
    values: ['in'],
    schema: obj(
      {
        op: lit('in'),
        value: ref('BindingExpr'),
        list: arr(literalValue),
      },
      ['op', 'value', 'list'],
    ),
  },
  {
    values: ['empty', 'nonEmpty'],
    schema: obj(
      {
        op: en('empty', 'nonEmpty'),
        value: ref('BindingExpr'),
      },
      ['op', 'value'],
    ),
  },
  {
    values: ['some', 'every'],
    schema: obj(
      {
        op: en('some', 'every'),
        from: str,
        where: predicateRef,
      },
      ['op', 'from', 'where'],
    ),
  },
  {
    values: ['hasRole'],
    schema: obj({ op: lit('hasRole'), role: str }, ['op', 'role']),
  },
  {
    values: ['hasEntitlement'],
    schema: obj({ op: lit('hasEntitlement'), entitlement: str }, ['op', 'entitlement']),
  },
  {
    values: ['tagGood'],
    schema: obj({ op: lit('tagGood'), tag: str }, ['op', 'tag']),
  },
  {
    values: ['and', 'or'],
    schema: obj(
      {
        op: en('and', 'or'),
        clauses: arr(predicateRef),
      },
      ['op', 'clauses'],
    ),
  },
  {
    values: ['not'],
    schema: obj({ op: lit('not'), clause: predicateRef }, ['op', 'clause']),
  },
])

const stackScript = obj(
  {
    label: nstr,
    description: str,
    mutates: bool,
    confirmTitle: str,
    confirmMessage: str,
    confirmActionLabel: str,
    code: nstr,
  },
  ['label', 'code'],
)

const actionButtonSpec = obj(
  {
    id: nstr,
    label: str,
    description: str,
    badge: str,
    hotkey: str,
    variant: en('primary', 'secondary', 'ghost', 'danger'),
    disabled: predicateRef,
    visible: predicateRef,
    actions: actionArray,
  },
  ['id', 'label', 'actions'],
)

const selectOptionSpec = obj({ value: str, label: str }, ['value', 'label'])
const dynamicOptionsSpec = obj(
  {
    rowsPath: str,
    valueKey: str,
    labelKey: str,
  },
  ['rowsPath', 'valueKey'],
)
const udcSourceSpec = obj({ sy: nstr, rt: nstr }, ['sy', 'rt'])

const scanClassificationRule = obj(
  {
    id: nstr,
    label: str,
    tone: badgeTone,
    prefix: str,
    pattern: str,
    stripPrefix: bool,
    targetStateKey: str,
    onMatch: actionArray,
  },
  ['id', 'label'],
)

const searchModeSpec = obj(
  {
    id: nstr,
    label: str,
    kind: en('scan', 'text', 'date'),
    binding: nstr,
    queryInput: nstr,
    keyboard: en('default', 'numeric', 'none'),
    placeholder: str,
  },
  ['id', 'label', 'kind', 'binding', 'queryInput'],
)

const formFieldSpec = obj(
  {
    id: nstr,
    kind: en(
      'text',
      'textarea',
      'number',
      'quantity',
      'scan',
      'select',
      'lookup',
      'date',
      'switch',
      'signature',
      'location',
      'rfidBatch',
      'scaleWeight',
    ),
    label: str,
    stateKey: str,
    placeholder: str,
    hint: str,
    options: arr(selectOptionSpec),
    optionsSource: dynamicOptionsSpec,
    udc: udcSourceSpec,
    lookupBinding: str,
    lookupQueryInput: str,
    lookupValueKey: str,
    lookupLabelKey: str,
    searchModes: arr(searchModeSpec),
    accumulateSuffix: str,
    clearOnScan: bool,
    scanRules: arr(scanClassificationRule),
    gs1Map: rec(str),
    geofence: obj(
      {
        latitude: num,
        longitude: num,
        radiusMeters: num,
        label: str,
      },
      ['latitude', 'longitude', 'radiusMeters'],
    ),
    rfid: obj({
      epcPrefix: str,
      maxTags: num,
      minRssiDbm: num,
      deduplicate: bool,
    }),
    scale: obj(
      {
        expectedUnit: en('LB', 'KG', 'G', 'OZ'),
        allowTare: bool,
        requireStable: bool,
        minNetWeight: num,
        maxNetWeight: num,
      },
      ['expectedUnit'],
    ),
    onScan: actionArray,
    unit: str,
    unitKey: str,
    required: bool,
    requiredWhen: predicateRef,
    colSpan: en(1, 2),
    maxLength: num,
    ddAlias: str,
    decimals: num,
    metadataSource: en('jde', 'inferred'),
    min: num,
    max: num,
    minExpr: ref('BindingExpr'),
    maxExpr: ref('BindingExpr'),
    step: num,
    rows: num,
    disabled: predicateRef,
    visible: predicateRef,
    onChange: actionArray,
  },
  ['id', 'kind', 'label', 'stateKey'],
)

const formValidationRule = obj(
  {
    id: nstr,
    fieldKey: str,
    severity: en('block', 'warn'),
    when: predicateRef,
    message: ref('BindingExpr'),
  },
  ['id', 'when', 'message'],
)

const columnFormulaSpec = obj(
  {
    op: en('add', 'sub', 'mul', 'div'),
    leftKey: nstr,
    rightKey: nstr,
  },
  ['op', 'leftKey', 'rightKey'],
)

const tableColumnSpec = obj(
  {
    key: str,
    label: str,
    format: columnFormat,
    width: en('compact', 'auto', 'wide'),
    summary: en('sum', 'avg', 'count'),
    decimalShift: num,
    currencyCode: str,
    currencyKey: str,
    toneMap: rec(badgeTone),
    template: str,
    formula: columnFormulaSpec,
    editable: bool,
    editType: en('text', 'number', 'select'),
    editOptions: arr(selectOptionSpec),
    required: bool,
    requiredWhen: predicateRef,
    min: num,
    max: num,
    minExpr: ref('BindingExpr'),
    maxExpr: ref('BindingExpr'),
    maxLength: num,
    pattern: str,
  },
  ['key', 'label'],
)

const tableRowRuleSpec = obj(
  {
    id: nstr,
    when: predicateRef,
    tone: en('danger', 'warning', 'success', 'info'),
    label: str,
  },
  ['id', 'when', 'tone'],
)

const tableGroupAggregateSpec = obj(
  {
    label: str,
    op: en('count', 'sum', 'min', 'max', 'avg'),
    field: str,
    format: columnFormat,
  },
  ['label', 'op'],
)

const tableGroupHeaderSpec = obj({
  aggregates: arr(tableGroupAggregateSpec),
  actions: arr(actionButtonSpec),
})

const tableBulkActionSpec = obj(
  {
    label: str,
    binding: nstr,
    inputs: bindingRecord,
    rowKeyFields: stringArray,
    approvalPolicyId: nstr,
    approvalAmountExpr: ref('BindingExpr'),
    approvalRequesterExpr: ref('BindingExpr'),
    confirm: bool,
    onSuccess: actionArray,
  },
  ['label', 'binding', 'inputs'],
)

const tableMobileCardSpec = obj(
  {
    titleKey: nstr,
    subtitleKey: str,
    badgeKey: str,
    metricKey: str,
    detailKeys: stringArray,
  },
  ['titleKey'],
)

const factItemSpec = obj(
  {
    label: str,
    value: ref('BindingExpr'),
    format: columnFormat,
    decimalShift: num,
    currencyCode: str,
    currencyKey: str,
  },
  ['label', 'value'],
)

const metricItemSpec = obj(
  {
    id: nstr,
    label: str,
    rowsPath: str,
    aggregate: en('count', 'sum', 'avg', 'min', 'max'),
    fieldKey: str,
    formula: columnFormulaSpec,
    format: columnFormat,
    decimalShift: num,
    currencyCode: str,
    where: predicateRef,
    warningThreshold: num,
    criticalThreshold: num,
    thresholdDirection: en('above', 'below'),
    filterStateKey: str,
    filterValue: str,
    watchlistId: str,
    widgetId: str,
    onClick: actionArray,
  },
  ['id', 'label', 'rowsPath', 'aggregate'],
)

const tabsPaneSpec = obj(
  {
    key: nstr,
    label: str,
    countExpr: ref('BindingExpr'),
    blocks: blockArray,
  },
  ['key', 'label', 'blocks'],
)

const stackCardGuard = obj(
  {
    allow: predicateRef,
    message: ref('BindingExpr'),
  },
  ['allow', 'message'],
)

const stackCard = obj(
  {
    id: nstr,
    title: nstr,
    description: str,
    guard: stackCardGuard,
    onEnter: actionArray,
    refreshSeconds: num,
    speakOnEnter: str,
    blocks: inlineBlockArray,
  },
  ['id', 'title', 'blocks'],
)

const stackDraftSpec = obj(
  {
    keys: nonEmptyStringArray,
    scopeKey: ref('BindingExpr'),
    revisioned: bool,
    resume: en('prompt', 'auto'),
    maxBytes: { kind: 'number', integer: true, minimum: 1 },
  },
  ['keys'],
)

const stackMeta = obj(
  {
    id: nstr,
    title: nstr,
    subtitle: str,
    description: str,
    docUrl: str,
    navigation: en('tabs', 'stepper'),
    printable: bool,
    emailBinding: str,
    targets: arr(ref('StackTarget')),
    draft: stackDraftSpec,
    requiredEntitlements: stringArray,
    translations: rec(rec(str)),
    watchlistAlerts: arr(
      obj(
        {
          watchlistId: nstr,
          label: str,
          minCount: num,
        },
        ['watchlistId'],
      ),
    ),
    rollout: obj(
      {
        ring: en('canary', 'pilot', 'all'),
        percentage: num,
      },
      ['ring', 'percentage'],
    ),
  },
  ['id', 'title'],
)

const tagBindingSpec = obj(
  {
    label: nstr,
    defaultPath: str,
    mode: en('read', 'write'),
    dataType,
    requireGoodQuality: bool,
  },
  ['label', 'mode'],
)

const signalBindingSpec = obj(
  {
    label: nstr,
    source: en('cafeone', 'opcua', 'gatewayStream'),
    key: str,
    targetStateKey: str,
    defaultPath: str,
    dataType,
    requireGoodQuality: bool,
  },
  ['label', 'source'],
)

const resourceProperties: Readonly<Record<string, SpecSchemaNode>> = {
  binding: nstr,
  params: bindingRecord,
  mediaObject: mediaObjectSchema,
  enabled: predicateRef,
  targetStateKey: str,
  cardIds: stringArray,
  cacheOffline: offlineCacheSpec,
}

const resourceSpec = union([
  obj(resourceProperties, ['binding']),
  obj(resourceProperties, ['mediaObject']),
])

const transactionStepBaseProperties: Readonly<Record<string, SpecSchemaNode>> = {
  id: nstr,
  label: nstr,
}

const transactionStepSpec = discriminated('kind', [
  {
    values: ['orchestration'],
    schema: obj(
      {
        ...transactionStepBaseProperties,
        kind: lit('orchestration'),
        binding: nstr,
        inputs: bindingRecord,
        repeatingRowsPath: str,
        approvalDecision: en('approve', 'reject'),
        repeatingInputs: bindingRecord,
        maxRows: num,
        maxBytes: num,
        targetStateKey: str,
        reconcile: reconcileBindingSpec,
      },
      ['id', 'label', 'kind', 'binding', 'inputs'],
    ),
  },
  {
    values: ['mediaUpload'],
    schema: obj(
      {
        ...transactionStepBaseProperties,
        kind: lit('mediaUpload'),
        structure: nstr,
        keyInputs: arr(ref('BindingExpr'), 1),
        filesStateKey: nstr,
      },
      ['id', 'label', 'kind', 'structure', 'keyInputs', 'filesStateKey'],
    ),
  },
  {
    values: ['forEach'],
    schema: obj(
      {
        ...transactionStepBaseProperties,
        kind: lit('forEach'),
        rowsPath: nstr,
        itemKeyFields: nonEmptyStringArray,
        maxItems: num,
        binding: nstr,
        inputs: bindingRecord,
        parentStepId: str,
        childRowsPath: str,
        parentKeyField: str,
        parentIdField: str,
        repeatingInputs: bindingRecord,
        maxRows: num,
        maxBytes: num,
        tempIdField: str,
        serverIdPath: str,
      },
      ['id', 'label', 'kind', 'rowsPath', 'itemKeyFields', 'binding', 'inputs'],
    ),
  },
  {
    values: ['printLabel'],
    schema: obj(
      {
        ...transactionStepBaseProperties,
        kind: lit('printLabel'),
        zplTemplate: nstr,
        copies: ref('BindingExpr'),
        printerEndpoint: ref('BindingExpr'),
      },
      ['id', 'label', 'kind', 'zplTemplate'],
    ),
  },
  {
    values: ['freshness'],
    schema: obj(
      {
        ...transactionStepBaseProperties,
        kind: lit('freshness'),
        binding: nstr,
        inputs: bindingRecord,
        stagedRowsPath: nstr,
        keys: nonEmptyStringArray,
        expect: arr(compareFieldExpectation),
        message: ref('BindingExpr'),
      },
      ['id', 'label', 'kind', 'binding', 'inputs', 'stagedRowsPath', 'keys'],
    ),
  },
])

const transactionSpec = obj(
  {
    label: nstr,
    description: str,
    offlineQueueable: bool,
    confirmTitle: str,
    confirmMessage: str,
    confirmActionLabel: str,
    steps: arr(transactionStepSpec, 1),
  },
  ['label', 'steps'],
)

const approvalTierSpec = obj(
  {
    id: nstr,
    label: str,
    role: str,
    anyone: bool,
    maxAmount: num,
    slaHours: num,
    escalateToRole: str,
  },
  ['id', 'label'],
)

const approvalPolicySpec = obj(
  {
    label: nstr,
    amountExpr: ref('BindingExpr'),
    tiers: arr(approvalTierSpec, 1),
    requesterExpr: ref('BindingExpr'),
    requireRequesterForSod: bool,
    refreshBeforeDecision: obj(
      {
        binding: nstr,
        inputs: bindingRecord,
        targetStateKey: nstr,
      },
      ['binding', 'targetStateKey'],
    ),
    requireReasonOnReject: bool,
    approveBinding: nstr,
    rejectBinding: str,
    approveInputs: bindingRecord,
    rejectInputs: bindingRecord,
    reasonStateKey: str,
    confirmTitle: str,
    confirmMessage: str,
  },
  ['label', 'amountExpr', 'tiers', 'approveBinding', 'approveInputs'],
)

function stackActionVariant(
  type: string,
  properties: Readonly<Record<string, SpecSchemaNode>>,
  required: readonly string[],
): SpecSchemaNode {
  return obj({ type: lit(type), ...properties }, ['type', ...required])
}

const stackAction = discriminated('type', [
  {
    values: ['setState'],
    schema: stackActionVariant('setState', { key: nstr, value: ref('BindingExpr') }, [
      'key',
      'value',
    ]),
  },
  {
    values: ['navigate'],
    schema: stackActionVariant('navigate', { cardId: nstr, presentation: en('card', 'drawer') }, [
      'cardId',
    ]),
  },
  { values: ['closeDrawer'], schema: stackActionVariant('closeDrawer', {}, []) },
  {
    values: ['callOrchestration'],
    schema: stackActionVariant(
      'callOrchestration',
      {
        binding: nstr,
        inputs: bindingRecord,
        mediaObject: mediaObjectSchema,
        preview: en('list', 'inline', 'split'),
        autoLoad: bool,
        repeatingRowsPath: str,
        approvalDecision: en('approve', 'reject'),
        repeatingInputs: bindingRecord,
        maxRows: num,
        maxBytes: num,
        targetStateKey: str,
        confirm: bool,
        onSuccess: actionArray,
        onFailure: actionArray,
      },
      ['binding', 'inputs'],
    ),
  },
  {
    values: ['runScript'],
    schema: stackActionVariant('runScript', { scriptId: nstr, confirm: bool }, ['scriptId']),
  },
  {
    values: ['openE1App'],
    schema: stackActionVariant(
      'openE1App',
      {
        appId: nstr,
        formId: nstr,
        version: str,
        params: bindingRecord,
        mode: num,
        queryId: str,
        personalFormId: str,
        adhocQueryJSON: union([str, rec(any)]),
        watchlistId: str,
      },
      ['appId', 'formId'],
    ),
  },
  {
    values: ['openE1Ube'],
    schema: stackActionVariant(
      'openE1Ube',
      {
        ubeId: nstr,
        version: str,
        launchAction: str,
        promptPO: str,
        syncRecent: bool,
      },
      ['ubeId'],
    ),
  },
  {
    values: ['openFastPath'],
    schema: stackActionVariant('openFastPath', { command: nstr }, ['command']),
  },
  { values: ['openMessageCenter'], schema: stackActionVariant('openMessageCenter', {}, []) },
  {
    values: ['sendE1Email'],
    schema: stackActionVariant(
      'sendE1Email',
      {
        formTitle: ref('BindingExpr'),
        parameterizedURL: ref('BindingExpr'),
        recipients: ref('BindingExpr'),
        showParameterizedURL: bool,
        mailtoInNewWindow: bool,
      },
      ['formTitle', 'parameterizedURL'],
    ),
  },
  {
    values: ['sendE1MeetingInvite'],
    schema: stackActionVariant(
      'sendE1MeetingInvite',
      {
        formTitle: ref('BindingExpr'),
        parameterizedURL: ref('BindingExpr'),
        recipients: ref('BindingExpr'),
        showParameterizedURL: bool,
        useThunderbird: bool,
      },
      ['formTitle', 'parameterizedURL'],
    ),
  },
  {
    values: ['printLabel'],
    schema: stackActionVariant(
      'printLabel',
      {
        label: str,
        format: en('zpl', 'jdeReport'),
        zplTemplate: str,
        printerEndpoint: ref('BindingExpr'),
        copies: ref('BindingExpr'),
        binding: str,
        inputs: bindingRecord,
        confirm: bool,
      },
      ['label', 'format'],
    ),
  },
  {
    values: ['runUbe'],
    schema: stackActionVariant(
      'runUbe',
      {
        reportName: nstr,
        reportVersion: nstr,
        label: str,
        targetStateKey: str,
        downloadPdf: bool,
        chunkedPdfOrchestration: str,
        confirm: bool,
      },
      ['reportName', 'reportVersion'],
    ),
  },
  {
    values: ['writeTag'],
    schema: stackActionVariant(
      'writeTag',
      { tag: nstr, value: ref('BindingExpr'), confirm: bool },
      ['tag', 'value'],
    ),
  },
  {
    values: ['runTransaction'],
    schema: stackActionVariant(
      'runTransaction',
      {
        transactionId: nstr,
        confirm: bool,
        onSuccess: actionArray,
        onFailure: actionArray,
      },
      ['transactionId'],
    ),
  },
  {
    values: ['collection'],
    schema: stackActionVariant(
      'collection',
      {
        op: en('append', 'upsert', 'patch', 'remove', 'clear'),
        target: nstr,
        identity: stringArray,
        values: bindingRecord,
        mergeSumKeys: stringArray,
        onDuplicate: en('reject', 'merge'),
        where: predicateRef,
        max: { kind: 'number', integer: true, minimum: 0 },
        duplicateMessage: ref('BindingExpr'),
      },
      ['op', 'target'],
    ),
  },
  {
    values: ['scanMatch'],
    schema: stackActionVariant(
      'scanMatch',
      {
        value: ref('BindingExpr'),
        rowsPath: nstr,
        keys: nonEmptyStringArray,
        packTablePath: str,
        packBarcodeKey: str,
        packItemKey: str,
        packQtyKey: str,
        where: predicateRef,
        pick: en('first', 'unique'),
        targetStateKey: str,
        quantityStateKey: str,
        quantityFrom: str,
        onMatch: actionArray,
        onNoMatch: actionArray,
      },
      ['rowsPath', 'keys'],
    ),
  },
  {
    values: ['if'],
    schema: stackActionVariant(
      'if',
      {
        when: predicateRef,
        onTrue: actionArray,
        onFalse: actionArray,
      },
      ['when', 'onTrue'],
    ),
  },
  {
    values: ['assert'],
    schema: stackActionVariant(
      'assert',
      {
        when: predicateRef,
        message: ref('BindingExpr'),
        title: ref('BindingExpr'),
        severity: en('block', 'warn'),
      },
      ['when', 'message'],
    ),
  },
  {
    values: ['confirm'],
    schema: stackActionVariant(
      'confirm',
      {
        title: ref('BindingExpr'),
        message: ref('BindingExpr'),
        actionLabel: str,
        onConfirm: actionArray,
      },
      ['title', 'message'],
    ),
  },
  {
    values: ['feedback'],
    schema: stackActionVariant(
      'feedback',
      {
        tone: en('success', 'error', 'warning'),
        message: ref('BindingExpr'),
        speak: ref('BindingExpr'),
      },
      ['tone'],
    ),
  },
  {
    values: ['focusField'],
    schema: stackActionVariant('focusField', { fieldId: str, stateKey: str }, []),
  },
  {
    values: ['freshnessCheck'],
    schema: stackActionVariant(
      'freshnessCheck',
      {
        binding: nstr,
        inputs: bindingRecord,
        stagedRowsPath: nstr,
        keys: nonEmptyStringArray,
        expect: arr(compareFieldExpectation),
        targetStateKey: str,
        message: ref('BindingExpr'),
      },
      ['binding', 'inputs', 'stagedRowsPath', 'keys'],
    ),
  },
  { values: ['resetState'], schema: stackActionVariant('resetState', {}, []) },
])

interface LeafSchemaSource {
  readonly kind: LeafKind
  readonly schema: {
    readonly properties: Readonly<Record<string, SpecSchemaNode>>
    readonly required?: readonly string[] | undefined
  }
}

function leafBlockSchema(def: LeafSchemaSource): SpecSchemaNode {
  return obj(
    {
      id: nstr,
      kind: lit(def.kind),
      ...def.schema.properties,
      visible: predicateRef,
    },
    ['id', 'kind', ...(def.schema.required ?? [])],
  )
}

const bespokeBlockSchemas: Readonly<Record<BespokeKind, SpecSchemaNode>> = {
  section: obj(
    {
      id: nstr,
      kind: lit('section'),
      title: str,
      description: str,
      step: num,
      collapsible: bool,
      defaultCollapsed: bool,
      blocks: blockArray,
      visible: predicateRef,
    },
    ['id', 'kind', 'title', 'blocks'],
  ),
  split: obj(
    {
      id: nstr,
      kind: lit('split'),
      ratio: en('equal', 'wideLeft', 'wideRight'),
      left: blockArray,
      right: blockArray,
      visible: predicateRef,
    },
    ['id', 'kind', 'left', 'right'],
  ),
  tabs: obj(
    {
      id: nstr,
      kind: lit('tabs'),
      stateKey: str,
      tabs: arr(tabsPaneSpec, 1),
      visible: predicateRef,
    },
    ['id', 'kind', 'tabs'],
  ),
  form: obj(
    {
      id: nstr,
      kind: lit('form'),
      columns: en(1, 2),
      fields: arr(formFieldSpec),
      validations: arr(formValidationRule),
      actions: arr(actionButtonSpec),
      visible: predicateRef,
    },
    ['id', 'kind', 'fields', 'actions'],
  ),
  facts: obj(
    {
      id: nstr,
      kind: lit('facts'),
      title: str,
      items: arr(factItemSpec),
      visible: predicateRef,
    },
    ['id', 'kind', 'items'],
  ),
  metrics: obj(
    {
      id: nstr,
      kind: lit('metrics'),
      title: str,
      items: arr(metricItemSpec),
      visible: predicateRef,
    },
    ['id', 'kind', 'items'],
  ),
  chart: obj(
    {
      id: nstr,
      kind: lit('chart'),
      title: str,
      chartType: en('bar', 'horizontalBar', 'donut'),
      rowsPath: str,
      labelKey: str,
      valueKey: str,
      aggregate: en('sum', 'count', 'avg'),
      format: columnFormat,
      maxBars: num,
      filterStateKey: str,
      emptyMessage: str,
      visible: predicateRef,
    },
    ['id', 'kind', 'title', 'rowsPath', 'labelKey'],
  ),
  attachments: obj(
    {
      id: nstr,
      kind: lit('attachments'),
      title: str,
      binding: str,
      inputs: bindingRecord,
      mediaObject: mediaObjectSchema,
      preview: en('list', 'inline', 'split'),
      autoLoad: bool,
      textKey: str,
      itemsPath: str,
      nameKey: str,
      urlKey: str,
      addBinding: str,
      addNoteInput: str,
      uploadBinding: str,
      acceptedFileTypes: stringArray,
      maxFileSizeMb: num,
      emptyMessage: str,
      visible: predicateRef,
    },
    ['id', 'kind', 'title', 'binding', 'inputs'],
  ),
  decisionBar: obj(
    {
      id: nstr,
      kind: lit('decisionBar'),
      title: str,
      policyId: str,
      submittedAtExpr: ref('BindingExpr'),
      showSla: bool,
      visible: predicateRef,
    },
    ['id', 'kind', 'policyId'],
  ),
  table: obj(
    {
      id: nstr,
      kind: lit('table'),
      title: str,
      rowsPath: str,
      columns: arr(tableColumnSpec),
      filterField: str,
      filterStateKey: str,
      filterLabel: str,
      emptyMessage: str,
      selectStateKey: str,
      rowActionLabel: str,
      rowActionDisabled: predicateRef,
      rowActions: actionArray,
      rowButtons: arr(actionButtonSpec),
      bulkAction: tableBulkActionSpec,
      allowAddRow: bool,
      allowDeleteRow: bool,
      qbeRow: bool,
      groupBy: str,
      groupHeader: tableGroupHeaderSpec,
      rowRules: arr(tableRowRuleSpec),
      newRowTemplate: rec(literalValue),
      mobileCardTemplate: tableMobileCardSpec,
      pageSize: num,
      searchable: bool,
      sortable: bool,
      exportable: bool,
      visible: predicateRef,
    },
    ['id', 'kind', 'title', 'rowsPath', 'columns'],
  ),
  fileUpload: obj(
    {
      id: nstr,
      kind: lit('fileUpload'),
      title: str,
      description: str,
      targetStateKey: str,
      requiredColumns: stringArray,
      maxRows: num,
      visible: predicateRef,
    },
    ['id', 'kind', 'title', 'targetStateKey'],
  ),
  actions: obj(
    {
      id: nstr,
      kind: lit('actions'),
      layout: en('buttons', 'tiles'),
      buttons: arr(actionButtonSpec),
      visible: predicateRef,
    },
    ['id', 'kind', 'buttons'],
  ),
  rawResponse: obj(
    {
      id: nstr,
      kind: lit('rawResponse'),
      label: str,
      valuePath: str,
      visible: predicateRef,
    },
    ['id', 'kind', 'label', 'valuePath'],
  ),
}

function buildBlockVariants(): readonly {
  readonly values: readonly (string | number)[]
  readonly schema: SpecSchemaNode
}[] {
  const variants: {
    readonly values: readonly (string | number)[]
    readonly schema: SpecSchemaNode
  }[] = []
  for (const def of Object.values(LEAF_DEFS)) {
    variants.push({ values: [def.kind], schema: leafBlockSchema(def) })
  }
  for (const [kind, schema] of Object.entries(bespokeBlockSchemas)) {
    variants.push({ values: [kind], schema })
  }
  return variants
}

const stackBlock = discriminated('kind', buildBlockVariants())

const invariantEvent = tagged([
  { tag: 'mutation', schema: obj({ mutation: nstr }, ['mutation']) },
  { tag: 'card', schema: obj({ card: nstr }, ['card']) },
  { tag: 'when', schema: obj({ when: predicateRef }, ['when']) },
])

const stackInvariant = discriminated('kind', [
  {
    values: ['always'],
    schema: obj({ kind: lit('always'), holds: invariantEvent, trigger: invariantEvent }, [
      'kind',
      'holds',
    ]),
  },
  {
    values: ['alwaysNext'],
    schema: obj({ kind: lit('alwaysNext'), trigger: invariantEvent, next: invariantEvent }, [
      'kind',
      'trigger',
      'next',
    ]),
  },
  {
    values: ['eventually'],
    schema: obj(
      {
        kind: lit('eventually'),
        trigger: invariantEvent,
        goal: invariantEvent,
        withinSteps: { kind: 'number', integer: true, minimum: 0 },
      },
      ['kind', 'trigger', 'goal'],
    ),
  },
  {
    values: ['precedes'],
    schema: obj({ kind: lit('precedes'), before: invariantEvent, after: invariantEvent }, [
      'kind',
      'before',
      'after',
    ]),
  },
])

const stackSpec = obj(
  {
    version: lit(1),
    meta: ref('StackMeta'),
    orchestrations: rec(ref('OrchestrationBinding')),
    approvals: rec(approvalPolicySpec),
    transactions: rec(transactionSpec),
    resources: rec(resourceSpec),
    signals: rec(signalBindingSpec),
    tags: rec(tagBindingSpec),
    scripts: rec(stackScript),
    derived: rec(ref('BindingExpr')),
    urlParams: arr(nstr),
    cafeOneParams: rec(str),
    initialState: rec(any),
    initialCard: nstr,
    cards: arr(ref('StackCard'), 1),
    invariants: rec(stackInvariant),
  },
  ['version', 'meta', 'orchestrations', 'initialState', 'initialCard', 'cards'],
)

const stackSpecDefs: Readonly<Record<string, SpecSchemaNode>> = {
  StackTarget: en('e1', 'android', 'ios', 'ignition'),
  StackMeta: stackMeta,
  OrchestrationBinding: orchestrationBinding,
  StackCard: stackCard,
  StackBlock: stackBlock,
  StackAction: stackAction,
  BindingExpr: bindingExpr,
  StringOrTemplate: union([str, obj({ $template: str }, ['$template'])]),
  PredicateExpr: predicateExpr,
}

export const STACK_SPEC_SCHEMA_DOC: SpecSchemaDoc = {
  root: stackSpec,
  defs: stackSpecDefs,
}

export const STACK_SPEC_ROOT_SCHEMA = stackSpec
export const STACK_SPEC_SCHEMA_DEFS = stackSpecDefs
export const STACK_BLOCK_SCHEMA = stackBlock
export const STACK_ACTION_SCHEMA = stackAction
export const STACK_ACTION_BUTTON_SCHEMA = actionButtonSpec
export const STACK_CARD_SCHEMA = stackCard
export const STACK_META_SCHEMA = stackMeta
export const STACK_ORCHESTRATION_SCHEMA = orchestrationBinding
export const STACK_RESOURCE_SCHEMA = resourceSpec
export const STACK_TRANSACTION_SCHEMA = transactionSpec
export const STACK_APPROVAL_SCHEMA = approvalPolicySpec
export const STACK_SIGNAL_SCHEMA = signalBindingSpec
export const STACK_TAG_SCHEMA = tagBindingSpec
export const STACK_SCRIPT_SCHEMA = stackScript

function validateNodeWithDoc(
  node: SpecSchemaNode,
  raw: unknown,
  path: string,
  errors: string[],
): void {
  validateNodeAgainstDoc(STACK_SPEC_SCHEMA_DOC, node, raw, path, errors)
}

export function validateStackSpecShape(raw: unknown, errors: string[]): void {
  validateAgainstSchema(STACK_SPEC_SCHEMA_DOC, raw, '', errors)
}

export function validateStackBlockShape(block: unknown, path: string, errors: string[]): void {
  validateNodeWithDoc(STACK_BLOCK_SCHEMA, block, path, errors)
}

export function validateStackActionsShape(actions: unknown, path: string, errors: string[]): void {
  validateNodeWithDoc(actionArray, actions, path, errors)
}

export function validateActionButtonShape(button: unknown, path: string, errors: string[]): void {
  validateNodeWithDoc(STACK_ACTION_BUTTON_SCHEMA, button, path, errors)
}

export function generateStackSpecSchemaFromSource(): Readonly<Record<string, unknown>> {
  return generateJsonSchema(STACK_SPEC_SCHEMA_DOC)
}
