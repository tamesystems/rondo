import {
  ORCHESTRATION_INPUT_TYPES,
  walkOrchestrationSteps,
  type OrchestrationDataType,
  type OrchestrationDocument,
  type OrchestrationInputSpec,
} from './graph-ir.ts'
import type { InspectorOption } from './inspector-primitives.tsx'
import { START_FILES_VARS_OPTIONS } from './start-files-vars.tsx'
import { START_RUN_SCHEDULE_OPTIONS } from './start-run-schedule.tsx'

export type StartInputFormat = 'Generic' | 'JDE Standard'

export interface ArrayChildField {
  readonly name: string
  readonly displayName?: string | undefined
  readonly type: OrchestrationDataType
  readonly required?: boolean | undefined
  readonly useBlankDefault?: boolean | undefined
  readonly extra?: Readonly<Record<string, unknown>> | undefined
}

export interface StartStepValue {
  readonly name: string
  readonly stepId: string
  readonly stepName: string
  readonly type: OrchestrationDataType
}

/** Single-source option registry for the Start inspector. */
export const START_OPTIONS: readonly InspectorOption[] = [
  {
    id: 'start-input-format',
    section: 'Inputs',
    label: 'Input format',
    hint: 'Callers send each input as a plain name and value',
    keywords: ['Generic', 'JDE Standard', 'example request'],
    wirePath: 'inputFormat',
  },
  {
    id: 'start-inputs',
    section: 'Inputs',
    label: 'Inputs',
    hint: 'Parameters callers send when running this orchestration',
    keywords: ['inputTypes', 'displayName', 'defaultValue', 'useBlankDefault', 'dateFormat'],
    wirePath: 'inputTypes',
  },
  {
    id: 'start-input-array',
    section: 'Inputs',
    label: 'Array fields',
    keywords: ['array', 'nested', 'default rows'],
    wirePath: 'inputTypes[].array',
  },
  ...START_FILES_VARS_OPTIONS,
  {
    id: 'start-system-values',
    section: 'System values',
    label: 'System values',
    hint: 'JD Edwards fills these in on every run. Use them in mappings, messages and outputs',
    keywords: ['system values', 'Address Book Number', 'User ID', 'System Date'],
    wirePath: 'systemValues',
  },
  {
    id: 'start-step-values',
    section: 'Values from steps',
    label: 'Values from steps',
    keywords: ['step values', 'getAvailableOutputs', 'outputMappings'],
    wirePath: 'orchestrationSteps[].outputMappings',
  },
  ...START_RUN_SCHEDULE_OPTIONS,
]

const KNOWN_WIRE_TYPES = new Set<string>(ORCHESTRATION_INPUT_TYPES.map((o) => o.value))
const DATE_WIRE_RE = /^Date - [dMyHhms:/ .-]+$/
const CHILD_KEYS = new Set(['name', 'displayName', 'type', 'required', 'useBlankDefault'])
const SAMPLES: Readonly<Record<OrchestrationDataType, unknown>> = {
  String: 'string',
  Numeric: 0,
  Boolean: false,
  Date: '2026-01-01',
  Array: [],
  Object: {},
  File: 'example.dat',
  Unknown: 'string',
}
const NAME_KEYS = ['name', 'outputName', 'variableName', 'id'] as const

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const records = (v: unknown) => (Array.isArray(v) ? v.filter(isRecord) : [])
const trimmed = (rec: Readonly<Record<string, unknown>>, key: string) =>
  typeof rec[key] === 'string' ? rec[key].trim() : ''

function normalizeType(raw: unknown): OrchestrationDataType {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') {
    return 'String'
  }
  if (KNOWN_WIRE_TYPES.has(text)) {
    return text as Exclude<OrchestrationDataType, 'Unknown'>
  }
  return DATE_WIRE_RE.test(text) ? 'Date' : 'Unknown'
}

export function nextUnusedInputName(inputs: readonly { readonly name: string }[]): string {
  const used = new Set(inputs.map((i) => i.name.trim()))
  for (let n = 1; ; n += 1) {
    if (!used.has(`Input_${n}`)) {
      return `Input_${n}`
    }
  }
}

export function isDuplicateInputName(
  inputs: readonly { readonly name: string }[],
  name: string,
  ownIndex: number,
): boolean {
  const candidate = name.trim()
  return (
    candidate !== '' && inputs.some((row, i) => i !== ownIndex && row.name.trim() === candidate)
  )
}

export function rawInputWireType(doc: OrchestrationDocument, index: number): string {
  const input = doc.inputs[index]
  const list = Array.isArray(doc.rawSnapshot['inputTypes'] ?? doc.rawSnapshot['inputs'])
    ? ((doc.rawSnapshot['inputTypes'] ?? doc.rawSnapshot['inputs']) as readonly unknown[])
    : []
  const byName =
    input && list.find((item) => isRecord(item) && trimmed(item, 'name') === input.name)
  const rawRow = byName ?? list[index]
  const rawType = isRecord(rawRow) ? trimmed(rawRow, 'type') : ''
  if (!input) {
    return rawType
  }
  return rawType !== '' && normalizeType(rawType) === input.type ? rawType : input.type
}

export function isKnownInputWireType(rawType: string): boolean {
  const text = rawType.trim()
  return KNOWN_WIRE_TYPES.has(text) || DATE_WIRE_RE.test(text)
}

export function readArrayChildFields(input: OrchestrationInputSpec): readonly ArrayChildField[] {
  return records(input.extra['array']).map((item) => {
    const extra = Object.entries(item).filter(([k]) => !CHILD_KEYS.has(k))
    const { displayName, required, useBlankDefault } = item
    return {
      name: typeof item['name'] === 'string' ? item['name'] : '',
      type: normalizeType(item['type']),
      ...(typeof displayName === 'string' ? { displayName } : {}),
      ...(typeof required === 'boolean' ? { required } : {}),
      ...(typeof useBlankDefault === 'boolean' ? { useBlankDefault } : {}),
      ...(extra.length > 0 ? { extra: Object.fromEntries(extra) } : {}),
    }
  })
}

export function writeArrayChildFields(
  input: OrchestrationInputSpec,
  children: readonly ArrayChildField[],
): OrchestrationInputSpec {
  const array = children.map(({ extra, name, displayName, type, required, useBlankDefault }) => ({
    ...extra,
    name,
    ...(displayName !== undefined ? { displayName } : {}),
    type,
    ...(required !== undefined ? { required } : {}),
    ...(useBlankDefault !== undefined ? { useBlankDefault } : {}),
  }))
  return { ...input, extra: { ...input.extra, array } }
}

function sampleScalar(type: OrchestrationDataType, def: string | undefined, blank: boolean) {
  if (def !== undefined && def !== '') {
    if (type === 'Numeric') {
      return Number.isFinite(Number(def)) ? Number(def) : def
    }
    return type === 'Boolean' && (def === 'true' || def === 'false') ? def === 'true' : def
  }
  return def === '' || blank ? '' : SAMPLES[type]
}

export function buildExampleRequest(
  inputs: readonly OrchestrationInputSpec[],
  format: StartInputFormat = 'Generic',
): string {
  const named = inputs.filter((i) => i.name !== '')
  const scalar = (i: OrchestrationInputSpec) =>
    sampleScalar(i.type, i.defaultValue, i.extra['useBlankDefault'] === true)
  const childrenOf = (i: OrchestrationInputSpec) =>
    readArrayChildFields(i)
      .filter((c) => c.name !== '')
      .map((c) => [c.name, sampleScalar(c.type, undefined, c.useBlankDefault === true)] as const)
  const toPairs = (pairs: readonly (readonly [string, unknown])[]) =>
    pairs.map(([name, value]) => ({ name, value: String(value) }))
  if (format === 'JDE Standard') {
    const scalarInputs = toPairs(
      named.filter((i) => i.type !== 'Array').map((i) => [i.name, scalar(i)]),
    )
    const detailInputs = named
      .filter((i) => i.type === 'Array')
      .map((i) => {
        const pairs = childrenOf(i)
        return { name: i.name, repeatingInputs: pairs.length ? [{ inputs: toPairs(pairs) }] : [] }
      })
    const body = detailInputs.length
      ? { inputs: scalarInputs, detailInputs }
      : { inputs: scalarInputs }
    return JSON.stringify(body, null, 2)
  }
  const entries = named.map((i) => {
    if (i.type !== 'Array') {
      return [i.name, scalar(i)] as const
    }
    const pairs = childrenOf(i)
    return [i.name, pairs.length ? [Object.fromEntries(pairs)] : []] as const
  })
  return JSON.stringify(Object.fromEntries(entries), null, 2)
}

export function collectStartStepValues(doc: OrchestrationDocument): readonly StartStepValue[] {
  const out: StartStepValue[] = []
  const seen = new Set<string>()
  walkOrchestrationSteps(doc.steps, (step) => {
    const om = step.extra['outputMappings']
    const items: Record<string, unknown>[] = [...records(om)]
    if (isRecord(om)) {
      const forms = records(om['formOutputMappings'])
      const grids = [
        ...forms.flatMap((f) => records(f['gridOutputMappings'])),
        ...records(om['gridOutputMappings']),
      ]
      items.push(
        ...forms.flatMap((f) => records(f['outputMappings'])),
        ...grids.flatMap((g) => records(g['outputMappings'])),
        ...(isRecord(om['ruleOutputMapping']) ? [om['ruleOutputMapping']] : []),
        ...records(om['outputMappings']),
      )
    }
    for (const item of [...items, ...records(step.extra['outputs'])]) {
      const name = NAME_KEYS.map((k) => trimmed(item, k)).find(Boolean) ?? ''
      const key = `${step.id}\0${name}`
      if (name !== '' && !seen.has(key)) {
        seen.add(key)
        out.push({ name, stepId: step.id, stepName: step.name, type: normalizeType(item['type']) })
      }
    }
  })
  return out
}
