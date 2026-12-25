import type { StudioStepInputInfo } from './studio.ts'
import type { StudioUdoType } from './udo-catalog.ts'

// Pure UDO input extractor shared across live and offline Studio clients.
// EnterpriseOne Orchestrator Studio reads a step's required inputs from its UDO metadata
// (`/jderest/studio/udo/getSingle/{type}/{id}`), NOT from `/orchestrator/getStepInputs`
// (which actually returns downstream step outputs in `response.inputs.outList`).

const VAR_TOKEN_RE = /\$\{([^{}]+)\}/g
const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_.]*$/
const NUMERIC_OPERATORS = new Set(['>', '>=', '<', '<='])
const BOOL_STR: Readonly<Record<string, boolean>> = { true: true, false: false }

const JDE_DATA_TYPE_MAP: Readonly<Record<number, string>> = {
  1: 'Character',
  2: 'String',
  9: 'Numeric',
  11: 'Date',
  15: 'UTime',
  20: 'String',
}

type Rec = Readonly<Record<string, unknown>>

function isRec(value: unknown): value is Rec {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function recs(value: unknown): readonly Rec[] {
  return Array.isArray(value) ? value.filter(isRec) : []
}

function str(rec: Rec, key: string): string {
  const val = rec[key]
  return typeof val === 'string' ? val.trim() : ''
}

function firstStr(rec: Rec, keys: readonly string[]): string {
  for (const key of keys) {
    const val = str(rec, key)
    if (val !== '') {
      return val
    }
  }
  return ''
}

function optBool(rec: Rec, key: string): boolean | undefined {
  const val = rec[key]
  if (typeof val === 'boolean') {
    return val
  }
  return typeof val === 'string' ? BOOL_STR[val.trim().toLowerCase()] : undefined
}

function scalarStr(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim()
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return ''
}

function resolveFieldType(raw: unknown): string {
  if (typeof raw === 'number') {
    return JDE_DATA_TYPE_MAP[raw] ?? 'String'
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const numeric = Number(raw.trim())
    if (Number.isInteger(numeric) && JDE_DATA_TYPE_MAP[numeric] !== undefined) {
      return JDE_DATA_TYPE_MAP[numeric]
    }
    return raw.trim()
  }
  return 'String'
}

function extractTemplateVars(text: string): readonly string[] {
  const out: string[] = []
  for (const match of text.matchAll(VAR_TOKEN_RE)) {
    const name = match[1]?.trim()
    if (name) {
      out.push(name)
    }
  }
  return out
}

function makeInput(
  name: string,
  type = 'String',
  extras?: {
    readonly required?: boolean | undefined
    readonly defaultValue?: string | undefined
    readonly description?: string | undefined
  },
): StudioStepInputInfo | undefined {
  const clean = name.trim()
  if (clean === '') {
    return undefined
  }
  return {
    name: clean,
    type: type || 'String',
    ...(extras?.required !== undefined && { required: extras.required }),
    ...(extras?.defaultValue && { defaultValue: extras.defaultValue }),
    ...(extras?.description && { description: extras.description }),
  }
}

function extractDeclaredInputs(meta: Rec): (StudioStepInputInfo | undefined)[] {
  const out: (StudioStepInputInfo | undefined)[] = []
  for (const item of [...recs(meta['inputTypes']), ...recs(meta['inputs'])]) {
    const name = firstStr(item, ['name', 'inputName', 'variableName', 'id'])
    const type = resolveFieldType(
      item['type'] ?? item['valueType'] ?? item['dataType'] ?? item['inputType'],
    )
    const description = firstStr(item, ['description', 'label', 'title', 'displayName'])
    out.push(
      makeInput(name, type, {
        required: optBool(item, 'required'),
        defaultValue: scalarStr(item['defaultValue'] ?? item['default']),
        description: description !== name ? description : undefined,
      }),
    )
  }
  for (const param of recs(meta['parameters'])) {
    if (str(param, 'ioType') === 'out') {
      continue
    }
    out.push(
      makeInput(str(param, 'name'), resolveFieldType(param['dataType'] ?? param['type']), {
        required: optBool(param, 'required'),
      }),
    )
  }
  return out
}

function extractQueryConditionVars(queryObj: unknown): string[] {
  if (!isRec(queryObj)) {
    return []
  }
  const vars: string[] = []
  for (const cond of recs(queryObj['condition'])) {
    for (const val of recs(cond['value'])) {
      vars.push(...extractTemplateVars(str(val, 'content')))
    }
  }
  for (const group of recs(queryObj['complexQuery'])) {
    vars.push(...extractQueryConditionVars(group['query']))
  }
  return vars
}

function extractFormStepInputs(step: Rec): (StudioStepInputInfo | undefined)[] {
  const out: (StudioStepInputInfo | undefined)[] = []
  for (const action of recs(step['formActions'])) {
    if (str(action, 'type') === 'input') {
      out.push(
        makeInput(str(action, 'input'), 'String', {
          defaultValue: scalarStr(action['defaultValue']),
          description: str(action, 'title') || undefined,
        }),
      )
    }
  }
  for (const ic of recs(step['formInterconnects'])) {
    for (const v of extractTemplateVars(str(ic, 'value'))) {
      out.push(makeInput(v))
    }
  }
  return out
}

function extractConnectorStepInputs(step: Rec): (StudioStepInputInfo | undefined)[] {
  const rawConnector = step['connectorRequest'] ?? step['customRequest']
  if (!isRec(rawConnector)) {
    return []
  }
  return recs(rawConnector['inputs']).map((inp) =>
    makeInput(firstStr(inp, ['name', 'input']), resolveFieldType(inp['type'] ?? inp['dataType']), {
      required: optBool(inp, 'required'),
    }),
  )
}

function extractUbeStepInputs(step: Rec): (StudioStepInputInfo | undefined)[] {
  const ube = isRec(step['launchUBERequest']) ? step['launchUBERequest'] : undefined
  if (!ube) {
    return []
  }
  return recs(ube['riValues']).flatMap((ri) =>
    extractTemplateVars(str(ri, 'value')).map((v) => makeInput(v)),
  )
}

function extractSingleServiceRequestStep(step: Rec): (StudioStepInputInfo | undefined)[] {
  const dataReq = isRec(step['dataRequest']) ? step['dataRequest'] : undefined
  const queryInputs = dataReq
    ? extractQueryConditionVars(dataReq['query']).map((v) => makeInput(v))
    : []
  return [
    ...extractFormStepInputs(step),
    ...queryInputs,
    ...extractConnectorStepInputs(step),
    ...extractUbeStepInputs(step),
  ]
}

function extractRuleConditionInputs(meta: Rec): (StudioStepInputInfo | undefined)[] {
  const out: (StudioStepInputInfo | undefined)[] = []
  for (const cond of recs(meta['conditions'])) {
    const type =
      str(cond, 'type') || (NUMERIC_OPERATORS.has(str(cond, 'operator')) ? 'Numeric' : 'String')
    const val1 = isRec(cond['value1']) ? cond['value1'] : undefined
    const val2 = isRec(cond['value2']) ? cond['value2'] : undefined
    if (val1 || val2) {
      for (const side of [val1, val2]) {
        if (side && side['literalValue'] !== true) {
          out.push(makeInput(str(side, 'value'), type))
        }
      }
      continue
    }
    const left = str(cond, 'left')
    const right = str(cond, 'right')
    out.push(makeInput(left, type))
    if (IDENTIFIER_RE.test(right)) {
      out.push(makeInput(right, type))
    }
  }
  return out
}

function extractLexInputs(meta: Rec): (StudioStepInputInfo | undefined)[] {
  const raw = meta['lexDefinition']
  let parsed: unknown = raw
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!isRec(parsed)) {
    return []
  }
  return recs(parsed['structure'])
    .filter((entry) => str(entry, 'type') === 'DS' && entry['ioType'] !== 2)
    .map((entry) =>
      makeInput(str(entry, 'name'), resolveFieldType(entry['dataType']), {
        required: entry['isRequired'] === true ? true : undefined,
      }),
    )
}

function extractTemplateFieldInputs(meta: Rec): (StudioStepInputInfo | undefined)[] {
  const out: (StudioStepInputInfo | undefined)[] = []
  for (const key of ['messageSubject', 'messageBody', 'subject', 'body', 'bodyTemplate'] as const) {
    for (const v of extractTemplateVars(str(meta, key))) {
      out.push(makeInput(v))
    }
  }
  for (const filter of recs(meta['filters'])) {
    out.push(makeInput(str(filter, 'column')))
  }
  return out
}

/**
 * Extracts typed input parameters from any EnterpriseOne UDO metadata object (`ORCH`, `SREQ`,
 * `RULE`, `LEX`, `NTF`, etc.) using the exact wire fields Orchestrator Studio persists.
 */
export function extractUdoInputsFromMetaData(metaData: Rec): readonly StudioStepInputInfo[] {
  const all: (StudioStepInputInfo | undefined)[] = [
    ...extractDeclaredInputs(metaData),
    ...recs(metaData['serviceRequestSteps']).flatMap(extractSingleServiceRequestStep),
    ...extractRuleConditionInputs(metaData),
    ...extractLexInputs(metaData),
    ...extractTemplateFieldInputs(metaData),
  ]
  const seen = new Set<string>()
  const deduped: StudioStepInputInfo[] = []
  for (const item of all) {
    if (item && !seen.has(item.name)) {
      seen.add(item.name)
      deduped.push(item)
    }
  }
  return deduped
}

const STEP_TYPE_TO_UDO_TYPE: Readonly<Record<string, StudioUdoType>> = {
  ServiceRequest: 'SREQ',
  DataRequest: 'SREQ',
  FormRequest: 'SREQ',
  Connector: 'SREQ',
  Custom: 'SREQ',
  Report: 'SREQ',
  Message: 'SREQ',
  Attachment: 'SREQ',
  Watchlist: 'SREQ',
  Rule: 'RULE',
  Orchestration: 'ORCH',
  Notification: 'NTF',
  LogicExtension: 'LEX',
  CrossReference: 'XREF',
  WhiteList: 'WLST',
}

const OMW_PREFIX_TO_UDO_TYPE: readonly (readonly [RegExp, StudioUdoType])[] = [
  [/^ORCH?_/i, 'ORCH'],
  [/^SREQ?_/i, 'SREQ'],
  [/^RUL(?:E)?_/i, 'RULE'],
  [/^NTF_/i, 'NTF'],
  [/^LEX_/i, 'LEX'],
  [/^XREF?_/i, 'XREF'],
  [/^WLS(?:T)?_/i, 'WLST'],
  [/^SCH_/i, 'SCHEDULE'],
  [/^CONN?_/i, 'CONNECTIONS'],
]

export function resolveStepUdoType(
  omwObjectName: string,
  explicitUdoType: StudioUdoType | undefined,
  stepType: string | undefined,
  fallback: StudioUdoType,
): StudioUdoType {
  if (explicitUdoType !== undefined) {
    return explicitUdoType
  }
  if (stepType !== undefined) {
    const mapped = STEP_TYPE_TO_UDO_TYPE[stepType.trim()]
    if (mapped !== undefined) {
      return mapped
    }
  }
  for (const [pattern, udoType] of OMW_PREFIX_TO_UDO_TYPE) {
    if (pattern.test(omwObjectName)) {
      return udoType
    }
  }
  return fallback
}
