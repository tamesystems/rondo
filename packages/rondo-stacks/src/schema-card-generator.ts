import type {
  DiscoveredInput,
  DiscoveredOrchestration,
  DiscoveredOutput,
} from '@tamesystems/rondo-host'

import type {
  BindingExpr,
  FormFieldSpec,
  OrchestrationBinding,
  OrchestrationMode,
  StackBlock,
  StackCard,
  StackSpec,
  StackTarget,
  TableColumnSpec,
  UdcSourceSpec,
} from './spec.ts'

// Deterministic 1-click Schema-Driven Card Generator (zero LLM required).
// Inspects `/discover.ais` inputs/outputs, optional `/jargonservice.ais` Data Dictionary labels,
// and optional `F0005` UDC bindings to scaffold lint-clean forms, results tables, and handheld cards.

export interface SchemaCardGeneratorOptions {
  readonly orchestration: DiscoveredOrchestration
  /** Optional JDE Data Dictionary / Jargon label overrides keyed by uppercase alias (e.g. `LITM: 'Item Number'`). */
  readonly jargonLabels?: Readonly<Record<string, string>> | undefined
  /** Optional UDC (`F0005`) bindings keyed by input name or uppercase alias (e.g. `DCTO: { sy: '00', rt: 'DT' }`). */
  readonly udcBindings?: Readonly<Record<string, UdcSourceSpec>> | undefined
  /** Target platform influencing default scan/quantity ergonomics (`'e1' | 'android' | 'ios'`). */
  readonly target?: StackTarget | undefined
  /** Override auto-inferred `'query' | 'mutation'` mode. */
  readonly mode?: OrchestrationMode | undefined
  readonly cardId?: string | undefined
  readonly bindingKey?: string | undefined
}

export interface GeneratedSchemaCard {
  readonly bindingKey: string
  readonly binding: OrchestrationBinding
  readonly card: StackCard
  readonly initialStatePatch: Readonly<Record<string, unknown>>
}

const MUTATION_NAME_RE =
  /(?:CREATE|ADD|UPDATE|EDIT|POST|DELETE|REMOVE|APPROVE|RELEASE|TRANSFER|RECEIVE|ISSUE|ADJUST|COUNT|SUBMIT)/i
const DATE_NAME_RE = /(?:DATE|TRDJ|DGL|DRQJ|MMEJ|UPMJ|IVD|PDDJ|_DT$)/i
const QTY_NAME_RE = /(?:QTY|QUANTITY|TRQT|UORG|SOQS|UREC|COUNT)/i
const SCAN_NAME_RE =
  /(?:ITEM|LITM|AITM|LOCN|LOCATION|LOT|LOTN|SERIAL|BARCODE|PALLET|LPN|ORDER|DOCO)/i

function slugifyId(raw: string, fallback: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
  return clean || fallback
}

function toCamelKey(raw: string, fallback: string): string {
  const parts = raw
    .trim()
    .replaceAll(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (parts.length === 0) {
    return fallback
  }
  return parts
    .map((part, idx) =>
      idx === 0
        ? part.toLowerCase()
        : `${part.charAt(0).toUpperCase()}${part.slice(1).toLowerCase()}`,
    )
    .join('')
}

function humanizeName(raw: string): string {
  const spaced = raw
    .replaceAll(/[_-]+/g, ' ')
    .replaceAll(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
  if (spaced === '') {
    return 'Field'
  }
  return spaced.replaceAll(/\b\w/g, (ch) => ch.toUpperCase())
}

function resolveLabel(name: string, jargonLabels?: Readonly<Record<string, string>>): string {
  if (jargonLabels !== undefined) {
    const upper = name.trim().toUpperCase()
    const hit = jargonLabels[upper] ?? jargonLabels[name]
    if (hit && hit.trim() !== '') {
      return hit.trim()
    }
  }
  return humanizeName(name)
}

function resolveUdc(
  name: string,
  udcBindings?: Readonly<Record<string, UdcSourceSpec>>,
): UdcSourceSpec | undefined {
  if (udcBindings === undefined) {
    return undefined
  }
  return udcBindings[name] ?? udcBindings[name.trim().toUpperCase()]
}

function inferFieldKind(
  input: DiscoveredInput,
  udc: UdcSourceSpec | undefined,
  isHandheld: boolean,
): FormFieldSpec['kind'] {
  if (udc !== undefined) {
    return 'select'
  }
  const typeLower = input.type.trim().toLowerCase()
  if (typeLower.includes('bool')) {
    return 'switch'
  }
  if (typeLower.includes('date') || DATE_NAME_RE.test(input.name)) {
    return 'date'
  }
  if (QTY_NAME_RE.test(input.name)) {
    return 'quantity'
  }
  if (typeLower.includes('num') || typeLower.includes('int') || typeLower.includes('dec')) {
    return 'number'
  }
  if (isHandheld && SCAN_NAME_RE.test(input.name)) {
    return 'scan'
  }
  return 'text'
}

function buildInputFields(
  inputs: readonly DiscoveredInput[],
  jargonLabels: Readonly<Record<string, string>> | undefined,
  udcBindings: Readonly<Record<string, UdcSourceSpec>> | undefined,
  isHandheld: boolean,
): {
  readonly fields: FormFieldSpec[]
  readonly callInputs: Record<string, BindingExpr>
  readonly statePatch: Record<string, unknown>
} {
  const fields: FormFieldSpec[] = []
  const callInputs: Record<string, BindingExpr> = {}
  const statePatch: Record<string, unknown> = {}

  for (const [i, input] of inputs.entries()) {
    const stateKey = toCamelKey(input.name, `input${i + 1}`)
    const udc = resolveUdc(input.name, udcBindings)
    const kind = inferFieldKind(input, udc, isHandheld)
    fields.push({
      id: slugifyId(input.name, `field-${i + 1}`),
      kind,
      label: resolveLabel(input.name, jargonLabels),
      stateKey,
      ...(input.required === true ? { required: true } : {}),
      ...(udc !== undefined ? { udc } : {}),
      ...(kind === 'quantity' ? { min: 0, step: 1 } : {}),
    })
    callInputs[input.name] = { $state: stateKey }
    statePatch[stateKey] = kind === 'switch' ? false : ''
  }
  return { fields, callInputs, statePatch }
}

function inferColumnFormat(output: DiscoveredOutput): TableColumnSpec['format'] | undefined {
  const typeLower = (output.type ?? 'String').trim().toLowerCase()
  if (typeLower.includes('date') || DATE_NAME_RE.test(output.name)) {
    return 'date'
  }
  if (typeLower.includes('num') || typeLower.includes('int') || typeLower.includes('dec')) {
    return 'number'
  }
  return undefined
}

function buildResultBlocks(options: {
  readonly outputs: readonly DiscoveredOutput[]
  readonly resultStateKey: string
  readonly title: string
  readonly jargonLabels: Readonly<Record<string, string>> | undefined
  readonly isHandheld: boolean
  readonly cardSlug: string
}): StackBlock[] {
  const { outputs, resultStateKey, title, jargonLabels, isHandheld, cardSlug } = options
  if (outputs.length === 0) {
    return [
      {
        kind: 'rawResponse',
        id: `${cardSlug}-raw`,
        label: `${title} Reply`,
        valuePath: resultStateKey,
      },
    ]
  }
  const columns: TableColumnSpec[] = outputs.map((out) => {
    const fmt = inferColumnFormat(out)
    return {
      key: out.name,
      label: resolveLabel(out.name, jargonLabels),
      ...(fmt !== undefined ? { format: fmt } : {}),
    }
  })
  const [firstCol, secondCol] = columns
  const numericCol = columns.find((c) => c.format === 'number')
  return [
    {
      kind: 'table',
      id: `${cardSlug}-results`,
      title: `${title} Results`,
      rowsPath: resultStateKey,
      searchable: true,
      columns,
      ...(isHandheld && firstCol !== undefined
        ? {
            mobileCardTemplate: {
              titleKey: firstCol.key,
              ...(secondCol ? { subtitleKey: secondCol.key } : {}),
              ...(numericCol && numericCol.key !== firstCol.key
                ? { metricKey: numericCol.key }
                : {}),
            },
          }
        : {}),
    },
  ]
}

function normalizeOrchestrationInputFormat(
  raw: DiscoveredOrchestration['inputFormat'],
): OrchestrationBinding['inputFormat'] {
  if (raw === 'generic') {
    return 'generic'
  }
  if (raw === 'repeating') {
    return 'repeating'
  }
  return 'inputs'
}

function buildGeneratedBinding(
  orchestration: DiscoveredOrchestration,
  title: string,
  mode: OrchestrationMode,
): OrchestrationBinding {
  const outputs = orchestration.outputs ?? []
  return {
    name: orchestration.name,
    label: title,
    mode,
    inputFormat: normalizeOrchestrationInputFormat(orchestration.inputFormat),
    declaredInputs: orchestration.inputs.map((inp) => ({
      name: inp.name,
      type: inp.type,
      ...(inp.required === true ? { required: true } : {}),
    })),
    declaredOutputs: outputs.map((out) => ({
      name: out.name,
      type: out.type ?? 'String',
    })),
    ...(mode === 'mutation'
      ? {
          confirmTitle: `Confirm ${title}`,
          confirmMessage: `Submit ${title} to JD Edwards EnterpriseOne?`,
          confirmActionLabel: `Run ${title}`,
        }
      : {}),
  }
}

/**
 * Deterministically generates a lint-clean `StackCard`, `OrchestrationBinding`, and
 * `initialStatePatch` directly from `/discover.ais` + `/jargonservice.ais` + `F0005` metadata.
 */
function resolveGeneratedFormColumns(isHandheld: boolean, fieldCount: number): 2 | undefined {
  return !isHandheld && fieldCount >= 6 ? 2 : undefined
}

export function generateCardFromOrchestration(
  options: SchemaCardGeneratorOptions,
): GeneratedSchemaCard {
  const { orchestration, jargonLabels, udcBindings } = options
  const isHandheld = options.target === 'android' || options.target === 'ios'
  const mode: OrchestrationMode =
    options.mode ?? (MUTATION_NAME_RE.test(orchestration.name) ? 'mutation' : 'query')
  const title = humanizeName(orchestration.name.replace(/^(?:ORCH|E1)_/i, ''))
  const cardId = options.cardId?.trim() || slugifyId(orchestration.name, 'generated-card')
  const bindingKey =
    options.bindingKey?.trim() || toCamelKey(orchestration.name, 'generatedService')
  const resultStateKey = `${bindingKey}Results`

  const { fields, callInputs, statePatch } = buildInputFields(
    orchestration.inputs,
    jargonLabels,
    udcBindings,
    isHandheld,
  )
  statePatch[resultStateKey] = []

  const binding = buildGeneratedBinding(orchestration, title, mode)
  const submitLabel = mode === 'mutation' ? `Submit ${title}` : `Search ${title}`
  const formColumns = resolveGeneratedFormColumns(isHandheld, fields.length)
  const formBlock: StackBlock = {
    kind: 'form',
    id: `${cardId}-form`,
    ...(formColumns !== undefined ? { columns: formColumns } : {}),
    fields,
    actions: [
      {
        id: `${cardId}-submit`,
        label: submitLabel,
        variant: 'primary',
        actions: [
          {
            type: 'callOrchestration',
            binding: bindingKey,
            inputs: callInputs,
            targetStateKey: resultStateKey,
          },
        ],
      },
    ],
  }

  const resultBlocks = buildResultBlocks({
    outputs: orchestration.outputs ?? [],
    resultStateKey,
    title,
    jargonLabels,
    isHandheld,
    cardSlug: cardId,
  })

  return {
    bindingKey,
    binding,
    initialStatePatch: statePatch,
    card: {
      id: cardId,
      title,
      ...(orchestration.description ? { description: orchestration.description } : {}),
      blocks: [formBlock, ...resultBlocks],
    },
  }
}

/** Merges a `GeneratedSchemaCard` into an existing `StackSpec` cleanly without mutating the input. */
export function applyGeneratedCardToSpec(
  spec: StackSpec,
  generated: GeneratedSchemaCard,
): StackSpec {
  const existingIdx = spec.cards.findIndex((c) => c.id === generated.card.id)
  const cards =
    existingIdx >= 0
      ? spec.cards.map((c, idx) => (idx === existingIdx ? generated.card : c))
      : [...spec.cards, generated.card]
  return {
    ...spec,
    initialState: {
      ...generated.initialStatePatch,
      ...spec.initialState,
    },
    orchestrations: {
      ...spec.orchestrations,
      [generated.bindingKey]: generated.binding,
    },
    cards,
  }
}
