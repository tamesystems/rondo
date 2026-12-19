import { css, on, type RemixNode } from 'remix/component'

import { assertNever } from '@tamesystems/rondo-host'
import {
  classifyTemplateToken,
  evaluateExpr,
  evaluateText,
  formatRelativeDate,
  getBlockChildLists,
  JDE_DATA_DICTIONARY,
  readPath,
  TEMPLATE_TOKEN_RE,
  walkBlockTree,
  type BindingExpr,
  type FormFieldSpec,
  type JdeDataDictionaryEntry,
  type PredicateExpr,
  type StackBlock,
  type StackSpec,
  type TableColumnSpec,
} from '@tamesystems/rondo-stacks'
import {
  Button,
  color,
  font,
  Icon,
  muted,
  Select,
  SelectField,
  TextField,
  typeScale,
} from '@tamesystems/rondo-ui'

export type BindableCategory =
  | 'Row columns'
  | 'Form fields'
  | 'Selected row'
  | 'CaféOne parent'
  | 'PLC tags'
  | 'Saved state'
  | 'User & E1'

export type BindableValueType = 'text' | 'number' | 'date' | 'boolean' | 'row' | 'list' | 'tag'
export type BindableProvenance = 'jde' | 'inferred' | 'state' | 'cafeone' | 'host'

export interface BindableValueOption {
  readonly key: string
  readonly token: string
  readonly label: string
  readonly category: BindableCategory
  readonly valueType: BindableValueType
  readonly valuePreview?: string | undefined
  readonly ruleRef?: string | undefined
  readonly ddAlias?: string | undefined
  readonly udcCode?: string | undefined
  readonly provenance?: BindableProvenance | undefined
  readonly maxLength?: number | undefined
  readonly decimals?: number | undefined
}

const KEY_TO_DD_HINT: Readonly<Record<string, string>> = {
  branchplant: 'MCU',
  businessunit: 'MCU',
  mcu: 'MCU',
  itemnumber: 'LITM',
  litm: 'LITM',
  shortitem: 'ITM',
  itm: 'ITM',
  lotnumber: 'LOTN',
  lot: 'LOTN',
  lotstatus: 'LOTS',
  targetlotstatus: 'LOTS',
  location: 'LOCN',
  ordernumber: 'DOCO',
  ordertype: 'DCTO',
  holdcode: 'HOLD',
  addressnumber: 'AN8',
  customer: 'AN8',
  supplier: 'AN8',
  company: 'CO',
}

function findDdEntry(alias: string): JdeDataDictionaryEntry | undefined {
  return JDE_DATA_DICTIONARY.find((entry) => entry.alias === alias)
}

/** Infers a JDE Data Dictionary alias from a column/state key (e.g. `F4108_LOTN` → `LOTN`). */
export function inferDdAliasFromKey(rawKey: string): string | undefined {
  const leaf = rawKey.includes('.') ? (rawKey.split('.').pop() ?? rawKey) : rawKey
  const tableColMatch = /^[A-Za-z][0-9]{4,5}_([A-Za-z0-9]{2,6})$/.exec(leaf)
  if (tableColMatch?.[1]) {
    const alias = tableColMatch[1].toUpperCase()
    if (findDdEntry(alias)) {
      return alias
    }
  }
  const direct = findDdEntry(leaf.toUpperCase())
  if (direct) {
    return direct.alias
  }
  const normalized = leaf.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()
  return KEY_TO_DD_HINT[normalized]
}

function formatFieldUdcCode(
  field: FormFieldSpec,
  ddEntry: JdeDataDictionaryEntry | undefined,
): string | undefined {
  if (field.udc) {
    return `${field.udc.sy}/${field.udc.rt}`
  }
  if (ddEntry?.udc) {
    return `${ddEntry.udc.productCode}/${ddEntry.udc.userDefinedCodes}`
  }
  return undefined
}

function resolveFieldProvenance(
  field: FormFieldSpec,
  explicitAlias: string | undefined,
  ddEntry: JdeDataDictionaryEntry | undefined,
): BindableProvenance {
  if (field.metadataSource === 'jde' || explicitAlias !== undefined) {
    return 'jde'
  }
  return ddEntry !== undefined ? 'inferred' : 'state'
}

function resolveFieldJdeMeta(field: FormFieldSpec): {
  readonly ddAlias?: string | undefined
  readonly udcCode?: string | undefined
  readonly provenance: BindableProvenance
  readonly maxLength?: number | undefined
  readonly decimals?: number | undefined
} {
  const explicitAlias = field.ddAlias?.trim().toUpperCase() || undefined
  const ddAlias = explicitAlias ?? inferDdAliasFromKey(field.stateKey)
  const ddEntry = ddAlias ? findDdEntry(ddAlias) : undefined
  return {
    ddAlias,
    udcCode: formatFieldUdcCode(field, ddEntry),
    provenance: resolveFieldProvenance(field, explicitAlias, ddEntry),
    maxLength: field.maxLength ?? ddEntry?.maxLength,
    decimals: field.decimals ?? ddEntry?.decimals,
  }
}

function resolveKeyJdeMeta(key: string): {
  readonly ddAlias?: string | undefined
  readonly udcCode?: string | undefined
  readonly provenance: BindableProvenance
  readonly sampleValue?: string | undefined
} {
  const ddAlias = inferDdAliasFromKey(key)
  const ddEntry = ddAlias ? findDdEntry(ddAlias) : undefined
  if (!ddEntry) {
    return { provenance: 'state' }
  }
  const hasJdePrefix = /(?:^|\.)[A-Z][0-9]{4,5}_/.test(key)
  return {
    ddAlias: ddEntry.alias,
    udcCode: ddEntry.udc ? `${ddEntry.udc.productCode}/${ddEntry.udc.userDefinedCodes}` : undefined,
    provenance: hasJdePrefix ? 'jde' : 'inferred',
    sampleValue: ddEntry.sampleValue,
  }
}

function inferFieldValueType(kind: string): BindableValueType {
  if (kind === 'number' || kind === 'quantity') {
    return 'number'
  }
  if (kind === 'date') {
    return 'date'
  }
  if (kind === 'checkbox' || kind === 'switch') {
    return 'boolean'
  }
  return 'text'
}

export function inferColumnValueType(format: string | undefined): BindableValueType {
  if (format === 'number' || format === 'currency') {
    return 'number'
  }
  if (format === 'date') {
    return 'date'
  }
  return 'text'
}

function inferRuntimeValueType(raw: unknown): BindableValueType {
  if (Array.isArray(raw)) {
    return 'list'
  }
  if (typeof raw === 'number') {
    return 'number'
  }
  if (typeof raw === 'boolean') {
    return 'boolean'
  }
  if (typeof raw === 'object' && raw !== null) {
    return 'row'
  }
  return 'text'
}

function summarizeObjectPreview(raw: object): string {
  if (Array.isArray(raw)) {
    return `[${raw.length} ${raw.length === 1 ? 'row' : 'rows'}]`
  }
  const keys = Object.keys(raw as Record<string, unknown>)
  return keys.length > 0 ? `{${keys.slice(0, 2).join(', ')}${keys.length > 2 ? '…' : ''}}` : '{}'
}

function summarizeLiveValue(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) {
    return undefined
  }
  if (typeof raw === 'object') {
    return summarizeObjectPreview(raw)
  }
  if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') {
    return undefined
  }
  const text = String(raw).trim()
  if (text === '') {
    return undefined
  }
  return text.length > 22 ? `${text.slice(0, 21)}…` : text
}

const PREVIEW_USER = { userId: 'JDE_USER', environment: 'JDV920' } as const

function mergedPreviewState(
  spec: StackSpec,
  previewState?: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return previewState ? { ...spec.initialState, ...previewState } : { ...spec.initialState }
}

/** Evaluates a binding or template expression against merged preview state and `spec.derived`. */
export function evaluateTemplatePreview(
  expr: BindingExpr,
  spec: StackSpec,
  previewState?: Readonly<Record<string, unknown>>,
): string {
  const target: BindingExpr =
    typeof expr === 'string' && expr.includes('{{') ? { $template: expr } : expr
  return evaluateText(target, {
    state: mergedPreviewState(spec, previewState),
    derivedDefs: spec.derived,
    user: PREVIEW_USER,
  }).trim()
}

function visitBlocksForValues(
  blocks: readonly StackBlock[],
  state: Readonly<Record<string, unknown>>,
  seen: Map<string, BindableValueOption>,
): void {
  for (const block of blocks) {
    if (block.kind === 'form') {
      for (const field of block.fields) {
        const meta = resolveFieldJdeMeta(field)
        seen.set(field.stateKey, {
          key: field.stateKey,
          token: `{{${field.stateKey}}}`,
          label: field.label || field.stateKey,
          category: 'Form fields',
          valueType: inferFieldValueType(field.kind),
          valuePreview: summarizeLiveValue(readPath(state, field.stateKey)),
          ruleRef: `state:${field.stateKey}`,
          ...meta,
        })
      }
    } else if (block.kind === 'table') {
      if (block.selectStateKey) {
        seen.set(block.selectStateKey, {
          key: block.selectStateKey,
          token: `{{${block.selectStateKey}}}`,
          label: `Selected row · ${block.title}`,
          category: 'Selected row',
          valueType: 'row',
          valuePreview: summarizeLiveValue(readPath(state, block.selectStateKey)),
          ruleRef: `state:${block.selectStateKey}`,
          provenance: 'state',
        })
        for (const col of block.columns) {
          const path = `${block.selectStateKey}.${col.key}`
          const meta = resolveKeyJdeMeta(col.key)
          seen.set(path, {
            key: path,
            token: `{{${path}}}`,
            label: `${col.label} · ${block.title}`,
            category: 'Selected row',
            valueType: inferColumnValueType(col.format),
            valuePreview: summarizeLiveValue(readPath(state, path)) ?? meta.sampleValue,
            ruleRef: `state:${path}`,
            ddAlias: meta.ddAlias,
            udcCode: meta.udcCode,
            provenance: meta.provenance,
          })
        }
      }
    } else {
      for (const child of getBlockChildLists(block)) {
        visitBlocksForValues(child.blocks, state, seen)
      }
    }
  }
}

function addCafeOneBindableValues(
  spec: StackSpec,
  state: Readonly<Record<string, unknown>>,
  seen: Map<string, BindableValueOption>,
): void {
  if (!spec.cafeOneParams) {
    return
  }
  for (const [stateKey, interconnectId] of Object.entries(spec.cafeOneParams)) {
    const meta = resolveKeyJdeMeta(stateKey)
    seen.set(stateKey, {
      key: stateKey,
      token: `{{${stateKey}}}`,
      label: `CaféOne ${interconnectId} → ${stateKey}`,
      category: 'CaféOne parent',
      valueType: 'text',
      valuePreview: summarizeLiveValue(readPath(state, stateKey)) ?? meta.sampleValue,
      ruleRef: `state:${stateKey}`,
      ddAlias: meta.ddAlias,
      udcCode: meta.udcCode,
      provenance: 'cafeone',
    })
  }
}

function addDerivedBindableValues(
  spec: StackSpec,
  state: Readonly<Record<string, unknown>>,
  seen: Map<string, BindableValueOption>,
): void {
  if (!spec.derived) {
    return
  }
  for (const [name, expr] of Object.entries(spec.derived)) {
    const value = evaluateExpr(expr, { state, derivedDefs: spec.derived, user: PREVIEW_USER })
    seen.set(`derived.${name}`, {
      key: `derived.${name}`,
      token: `{{derived.${name}}}`,
      label: `${name} (derived)`,
      category: 'Saved state',
      valueType: inferRuntimeValueType(value),
      valuePreview: summarizeLiveValue(value),
      provenance: 'state',
    })
  }
}

/** Collects categorized form fields, state keys, selected table columns, and user tokens with live value previews. */
export function collectBindableValues(
  spec: StackSpec,
  itemColumns?: readonly TableColumnSpec[],
  previewState?: Readonly<Record<string, unknown>>,
): BindableValueOption[] {
  const state = mergedPreviewState(spec, previewState)
  const seen = new Map<string, BindableValueOption>()
  if (itemColumns) {
    for (const col of itemColumns) {
      const key = `item.${col.key}`
      const meta = resolveKeyJdeMeta(col.key)
      seen.set(key, {
        key,
        token: `{{item.${col.key}}}`,
        label: `Row → ${col.label}`,
        category: 'Row columns',
        valueType: inferColumnValueType(col.format),
        valuePreview: meta.sampleValue,
        ruleRef: `item:${col.key}`,
        ddAlias: meta.ddAlias,
        udcCode: meta.udcCode,
        provenance: meta.provenance,
      })
    }
  }
  for (const key of Object.keys(state)) {
    const valueType = inferRuntimeValueType(state[key])
    const meta = valueType === 'list' ? { provenance: 'state' as const } : resolveKeyJdeMeta(key)
    seen.set(key, {
      key,
      token: `{{${key}}}`,
      label: key,
      category: 'Saved state',
      valueType,
      valuePreview: summarizeLiveValue(state[key]),
      ruleRef: `state:${key}`,
      ddAlias: 'ddAlias' in meta ? meta.ddAlias : undefined,
      udcCode: 'udcCode' in meta ? meta.udcCode : undefined,
      provenance: meta.provenance,
    })
  }
  for (const card of spec.cards) {
    visitBlocksForValues(card.blocks, state, seen)
  }
  addDerivedBindableValues(spec, state, seen)
  addCafeOneBindableValues(spec, state, seen)
  if (spec.tags) {
    for (const [tagKey, tagSpec] of Object.entries(spec.tags)) {
      const tagType: BindableValueType =
        tagSpec.dataType === 'number' || tagSpec.dataType === 'boolean' ? tagSpec.dataType : 'tag'
      seen.set(`tag.${tagKey}`, {
        key: `tag.${tagKey}`,
        token: `{{tag.${tagKey}}}`,
        label: `${tagSpec.label} (PLC tag)`,
        category: 'PLC tags',
        valueType: tagType,
        ruleRef: `tag:${tagKey}`,
      })
      seen.set(`tagQuality.${tagKey}`, {
        key: `tagQuality.${tagKey}`,
        token: `{{tagQuality.${tagKey}}}`,
        label: `${tagSpec.label} quality`,
        category: 'PLC tags',
        valueType: 'text',
        valuePreview: 'good',
      })
    }
  }
  seen.set('user.environment', {
    key: 'user.environment',
    token: '{{user.environment}}',
    label: 'JD Edwards environment',
    category: 'User & E1',
    valueType: 'text',
    valuePreview: 'JDV920',
    ruleRef: 'user:environment',
  })
  seen.set('user.userId', {
    key: 'user.userId',
    token: '{{user.userId}}',
    label: 'Signed-in user ID',
    category: 'User & E1',
    valueType: 'text',
    valuePreview: 'JDE_USER',
    ruleRef: 'user:userId',
  })
  seen.set('user.branchPlant', {
    key: 'user.branchPlant',
    token: '{{user.branchPlant}}',
    label: 'Active Branch/Plant (MCU)',
    category: 'User & E1',
    valueType: 'text',
    valuePreview: '00030',
    ruleRef: 'user:branchPlant',
  })
  seen.set('today', {
    key: 'today',
    token: '{{today}}',
    label: 'Today (ISO date)',
    category: 'User & E1',
    valueType: 'date',
    valuePreview: formatRelativeDate(0, 'iso'),
  })
  seen.set('today.julian', {
    key: 'today.julian',
    token: '{{today.julian}}',
    label: 'Today (JDE Julian CYYDDD)',
    category: 'User & E1',
    valueType: 'date',
    valuePreview: formatRelativeDate(0, 'jdeJulian'),
  })
  return [...seen.values()]
}

export const BINDABLE_CATEGORY_ORDER: readonly BindableCategory[] = [
  'Row columns',
  'Form fields',
  'Selected row',
  'CaféOne parent',
  'PLC tags',
  'Saved state',
  'User & E1',
]
const CATEGORY_ORDER = BINDABLE_CATEGORY_ORDER

/** Categorized dropdown that inserts a `{{placeholder}}` token with live evaluated value previews. */
export function renderInsertValuePicker(options: {
  readonly id: string
  readonly spec: StackSpec
  readonly itemColumns?: readonly TableColumnSpec[] | undefined
  readonly previewState?: Readonly<Record<string, unknown>> | undefined
  readonly onInsert: (token: string) => void
}): RemixNode {
  const values = collectBindableValues(options.spec, options.itemColumns, options.previewState)
  const grouped = CATEGORY_ORDER.map((category) => ({
    category,
    items: values.filter((entry) => entry.category === category),
  })).filter((group) => group.items.length > 0)

  return (
    <div mix={pickerRow}>
      <Select
        id={options.id}
        ariaLabel="Insert dynamic value"
        size="xs"
        value=""
        placeholder="+ Insert value…"
        resetAfterChange
        groups={grouped.map((group) => ({
          label: group.category,
          options: group.items.map((entry) => ({
            value: entry.token,
            label:
              entry.valuePreview !== undefined
                ? `${entry.label} = ${entry.valuePreview}`
                : entry.label,
          })),
        }))}
        onChange={(token) => {
          if (token !== '') {
            options.onInsert(token)
          }
        }}
      />
    </div>
  )
}

function normalizeTemplateToken(token: string): string {
  return token.startsWith('state.') ? token.slice('state.'.length) : token
}

function isKnownStatePath(
  path: string,
  rootKey: string,
  known: ReadonlySet<string>,
  rootsWithFields: ReadonlySet<string>,
): boolean {
  return (
    path !== '' &&
    (known.has(path) ||
      (!(path.includes('.') && rootsWithFields.has(rootKey)) && known.has(rootKey)))
  )
}

function isKnownTemplateToken(
  raw: string,
  known: ReadonlySet<string>,
  rootsWithFields: ReadonlySet<string>,
): boolean {
  if (known.has(raw)) {
    return true
  }
  const ref = classifyTemplateToken(raw)
  switch (ref.kind) {
    case 'today':
      return true
    case 'response':
    case 'step':
      return ref.path !== ''
    case 'item':
      return ref.path !== '' && !rootsWithFields.has('item')
    case 'derived':
    case 'tag':
    case 'tagQuality':
    case 'user':
      return false
    case 'state':
      return isKnownStatePath(ref.path, ref.rootKey, known, rootsWithFields)
    default:
      return assertNever(ref)
  }
}

export interface UnknownTemplateTokenMatch {
  readonly raw: string
  readonly start: number
  readonly end: number
}

/** Returns unknown `{{token}}` references with their matched source spans so callers can replace them cleanly. */
export function findUnknownTemplateTokenMatches(
  text: string,
  spec: StackSpec,
  itemColumns?: readonly TableColumnSpec[],
  previewState?: Readonly<Record<string, unknown>>,
  knownOptions?: readonly BindableValueOption[],
): UnknownTemplateTokenMatch[] {
  if (!text.includes('{{')) {
    return []
  }
  const options = knownOptions ?? collectBindableValues(spec, itemColumns, previewState)
  const known = new Set(options.map((entry) => entry.key))
  const rootsWithFields = new Set<string>()
  for (const key of known) {
    const dot = key.indexOf('.')
    if (dot > 0) {
      rootsWithFields.add(key.slice(0, dot))
    }
  }
  const unknown: UnknownTemplateTokenMatch[] = []
  const seen = new Set<string>()
  for (const match of text.matchAll(TEMPLATE_TOKEN_RE)) {
    const raw = match[1]?.trim() ?? ''
    if (raw !== '' && !isKnownTemplateToken(raw, known, rootsWithFields) && !seen.has(raw)) {
      seen.add(raw)
      const start = match.index
      unknown.push({ raw, start, end: start + match[0].length })
    }
  }
  return unknown
}

/** Returns any `{{token}}` references in a template string that do not match known state, row, tag, derived, or user keys. */
export function findUnknownTemplateTokens(
  text: string,
  spec: StackSpec,
  itemColumns?: readonly TableColumnSpec[],
  previewState?: Readonly<Record<string, unknown>>,
  knownOptions?: readonly BindableValueOption[],
): string[] {
  return findUnknownTemplateTokenMatches(text, spec, itemColumns, previewState, knownOptions).map(
    (entry) => entry.raw,
  )
}

export interface ActiveTemplateQuery {
  readonly start: number
  readonly end: number
  readonly query: string
}

/** Detects when the text caret is inside an open `{{...` template token so autocomplete can trigger live. */
export function findActiveTemplateQuery(
  text: string,
  caret: number,
): ActiveTemplateQuery | undefined {
  const clamped = Math.max(0, Math.min(caret, text.length))
  const before = text.slice(0, clamped)
  const openIdx = before.lastIndexOf('{{')
  if (openIdx < 0) {
    return undefined
  }
  const inside = before.slice(openIdx + 2)
  if (inside.includes('}}') || inside.includes('\n')) {
    return undefined
  }
  const after = text.slice(clamped)
  const closeMatch = /^[A-Za-z0-9_.-]*\s*\}\}/.exec(after)
  const end = closeMatch ? clamped + closeMatch[0].length : clamped
  return { start: openIdx, end, query: inside.trim() }
}

/** Filters bindable variables by path, human label, category, type, or live preview value. */
export function filterBindableValues(
  values: readonly BindableValueOption[],
  query: string,
): BindableValueOption[] {
  const raw = query.trim().toLowerCase()
  if (raw === '') {
    return [...values]
  }
  const normalized = raw.startsWith('state.') ? raw.slice('state.'.length) : raw
  const terms = normalized.split(/\s+/).filter(Boolean)
  return values.filter((entry) => {
    const haystack =
      `${entry.key} ${entry.token} ${entry.label} ${entry.category} ${entry.valueType} ${entry.valuePreview ?? ''} ${entry.ddAlias ?? ''} ${entry.udcCode ?? ''} ${entry.provenance ?? ''}`.toLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
}

/** Inserts a `{{token}}` at the caret, replacing any active `{{query` span cleanly without double braces. */
export function insertTemplateTokenAt(
  text: string,
  caret: number,
  token: string,
): { readonly value: string; readonly caret: number } {
  const active = findActiveTemplateQuery(text, caret)
  if (active) {
    const next = `${text.slice(0, active.start)}${token}${text.slice(active.end)}`
    return { value: next, caret: active.start + token.length }
  }
  const pos = Math.max(0, Math.min(caret, text.length))
  const before = text.slice(0, pos)
  const after = text.slice(pos)
  const needsSpace = before.length > 0 && !/[\s([{:/-]$/.test(before)
  const insert = needsSpace ? ` ${token}` : token
  return { value: `${before}${insert}${after}`, caret: pos + insert.length }
}

function editDistance(a: string, b: string): number {
  const m = a.length
  const n = b.length
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i++) {
    let prev = dp[0] ?? 0
    dp[0] = i
    for (let j = 1; j <= n; j++) {
      const temp = dp[j] ?? 0
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      dp[j] = Math.min((dp[j] ?? 0) + 1, (dp[j - 1] ?? 0) + 1, prev + cost)
      prev = temp
    }
  }
  return dp[n] ?? m + n
}

/** Finds the closest known variable for a typo like `{{selectedLot.F4108_LOT}}` so Studio can offer a 1-click fix. */
export function suggestClosestTemplateToken(
  unknownToken: string,
  values: readonly BindableValueOption[],
): BindableValueOption | undefined {
  const target = normalizeTemplateToken(unknownToken).toLowerCase()
  if (target === '') {
    return undefined
  }
  let best: BindableValueOption | undefined
  let bestScore = Number.POSITIVE_INFINITY
  for (const entry of values) {
    const candidate = entry.key.toLowerCase()
    const suffix = candidate.split('.').pop() ?? candidate
    const targetSuffix = target.split('.').pop() ?? target
    if (candidate.startsWith(target) || suffix === targetSuffix) {
      return entry
    }
    const dist = Math.min(editDistance(target, candidate), editDistance(targetSuffix, suffix) + 1)
    if (dist < bestScore) {
      bestScore = dist
      best = entry
    }
  }
  const maxDist = Math.max(3, Math.floor(target.length * 0.4))
  return bestScore <= maxDist ? best : undefined
}

function extractTemplateText(expr: BindingExpr | undefined, rawText?: string): string {
  if (rawText !== undefined) {
    return rawText
  }
  if (typeof expr === 'object' && expr !== null && '$template' in expr) {
    return expr.$template
  }
  return typeof expr === 'string' ? expr : ''
}

/** Shows a live evaluated preview chip for dynamic bindings and flags unknown `{{token}}` typos inline. */
export function renderBindingPreviewChip(options: {
  readonly spec: StackSpec
  readonly expr: BindingExpr | undefined
  readonly rawText?: string | undefined
  readonly itemColumns?: readonly TableColumnSpec[] | undefined
  readonly previewState?: Readonly<Record<string, unknown>> | undefined
}): RemixNode {
  const textToCheck = extractTemplateText(options.expr, options.rawText)
  const unknown = findUnknownTemplateTokens(
    textToCheck,
    options.spec,
    options.itemColumns,
    options.previewState,
  )
  if (unknown.length > 0) {
    return (
      <p mix={unknownBindingWarn} role="status">
        {`Unknown variable: ${unknown.map((t) => `{{${t}}}`).join(', ')}`}
      </p>
    )
  }
  const isDynamic =
    (typeof options.expr === 'object' && options.expr !== null) || textToCheck.includes('{{')
  if (!isDynamic || options.expr === undefined) {
    return null
  }
  const resolved = evaluateTemplatePreview(options.expr, options.spec, options.previewState)
  return (
    <p mix={livePreviewChip}>
      <span mix={livePreviewLabel}>Preview</span>
      <span mix={livePreviewValue}>{resolved || '(empty until filled)'}</span>
    </p>
  )
}

type ClauseOp =
  | 'nonEmpty'
  | 'empty'
  | 'hasRole'
  | 'hasEntitlement'
  | 'tagGood'
  | 'eq'
  | 'ne'
  | 'contains'
  | 'startsWith'
  | 'endsWith'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'

interface ParsedClause {
  readonly op: ClauseOp
  readonly ref: string
  readonly compareValue: string
}

type ParsedRuleGroup =
  | { readonly mode: 'none' }
  | { readonly mode: 'custom' }
  | { readonly mode: 'and' | 'or'; readonly clauses: readonly ParsedClause[] }

const CLAUSE_OPS: readonly { readonly value: ClauseOp; readonly label: string }[] = [
  { value: 'nonEmpty', label: 'is filled in' },
  { value: 'empty', label: 'is empty' },
  { value: 'hasRole', label: 'operator has JDE role (F95921)' },
  { value: 'hasEntitlement', label: 'operator has workflow entitlement' },
  { value: 'tagGood', label: 'Ignition PLC tag quality is Good' },
  { value: 'eq', label: 'equals' },
  { value: 'ne', label: 'does not equal' },
  { value: 'contains', label: 'contains' },
  { value: 'startsWith', label: 'starts with' },
  { value: 'endsWith', label: 'ends with' },
  { value: 'gt', label: 'is greater than (>)' },
  { value: 'gte', label: 'is at least (≥)' },
  { value: 'lt', label: 'is less than (<)' },
  { value: 'lte', label: 'is at most (≤)' },
]

function isClauseOp(value: string): value is ClauseOp {
  return CLAUSE_OPS.some((entry) => entry.value === value)
}

function readExprRef(expr: unknown): string | undefined {
  if (typeof expr !== 'object' || expr === null) {
    return undefined
  }
  if ('$state' in expr && typeof (expr as { readonly $state?: unknown }).$state === 'string') {
    return `state:${(expr as { readonly $state: string }).$state}`
  }
  if ('$user' in expr && typeof (expr as { readonly $user?: unknown }).$user === 'string') {
    return `user:${(expr as { readonly $user: string }).$user}`
  }
  if ('$item' in expr && typeof (expr as { readonly $item?: unknown }).$item === 'string') {
    return `item:${(expr as { readonly $item: string }).$item}`
  }
  return undefined
}

function buildExprFromRef(ref: string): BindingExpr {
  if (ref.startsWith('user:')) {
    const field = ref.slice('user:'.length)
    if (
      field === 'userId' ||
      field === 'environment' ||
      field === 'userName' ||
      field === 'branchPlant'
    ) {
      return { $user: field }
    }
  }
  if (ref.startsWith('item:')) {
    return { $item: ref.slice('item:'.length) }
  }
  return { $state: ref.startsWith('state:') ? ref.slice('state:'.length) : ref }
}

function readLiteralText(value: unknown): string | undefined {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return undefined
}

function parseSingleClause(predicate: PredicateExpr): ParsedClause | undefined {
  if (predicate.op === 'hasRole') {
    return { op: 'hasRole', ref: 'user:userId', compareValue: predicate.role }
  }
  if (predicate.op === 'hasEntitlement') {
    return { op: 'hasEntitlement', ref: 'user:userId', compareValue: predicate.entitlement }
  }
  if (predicate.op === 'tagGood') {
    return { op: 'tagGood', ref: 'user:userId', compareValue: predicate.tag }
  }
  if (predicate.op === 'empty' || predicate.op === 'nonEmpty') {
    const ref = readExprRef(predicate.value)
    return ref !== undefined ? { op: predicate.op, ref, compareValue: '' } : undefined
  }
  if ('left' in predicate) {
    const ref = readExprRef(predicate.left)
    const right = readLiteralText(predicate.right)
    if (ref !== undefined && right !== undefined) {
      return { op: predicate.op, ref, compareValue: right }
    }
  }
  return undefined
}

function parseRuleGroup(predicate: PredicateExpr | undefined): ParsedRuleGroup {
  if (predicate === undefined) {
    return { mode: 'none' }
  }
  if (predicate.op === 'and' || predicate.op === 'or') {
    const clauses: ParsedClause[] = []
    for (const child of predicate.clauses) {
      const parsed = parseSingleClause(child)
      if (parsed === undefined) {
        return { mode: 'custom' }
      }
      clauses.push(parsed)
    }
    return clauses.length > 0 ? { mode: predicate.op, clauses } : { mode: 'none' }
  }
  const single = parseSingleClause(predicate)
  return single ? { mode: 'and', clauses: [single] } : { mode: 'custom' }
}

function resolveClauseCompareValue(op: ClauseOp, raw: string): BindingExpr {
  const isNumeric = op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte'
  const trimmed = raw.trim()
  return isNumeric && trimmed !== '' && Number.isFinite(Number(trimmed)) ? Number(trimmed) : raw
}

function buildClausePredicate(clause: ParsedClause): PredicateExpr {
  if (clause.op === 'hasRole') {
    return { op: 'hasRole', role: clause.compareValue.trim() || '*ALL' }
  }
  if (clause.op === 'hasEntitlement') {
    return { op: 'hasEntitlement', entitlement: clause.compareValue.trim() || 'RECEIVING' }
  }
  if (clause.op === 'tagGood') {
    return { op: 'tagGood', tag: clause.compareValue.trim() || 'plcTag1' }
  }
  const target = buildExprFromRef(clause.ref)
  if (clause.op === 'empty' || clause.op === 'nonEmpty') {
    return { op: clause.op, value: target }
  }
  return {
    op: clause.op,
    left: target,
    right: resolveClauseCompareValue(clause.op, clause.compareValue),
  }
}

function buildRuleGroupPredicate(
  mode: 'and' | 'or',
  clauses: readonly ParsedClause[],
): PredicateExpr | undefined {
  if (clauses.length === 0) {
    return undefined
  }
  if (clauses.length === 1 && clauses[0] !== undefined) {
    return buildClausePredicate(clauses[0])
  }
  return { op: mode, clauses: clauses.map(buildClausePredicate) }
}

const CLAUSE_SUMMARY_OP: Record<ClauseOp, string> = {
  nonEmpty: 'is filled in',
  empty: 'is empty',
  hasRole: 'has JDE role',
  hasEntitlement: 'has entitlement',
  tagGood: 'PLC tag is Good',
  eq: 'equals',
  ne: 'does not equal',
  contains: 'contains',
  startsWith: 'starts with',
  endsWith: 'ends with',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
}

function collectFieldChoiceMap(
  spec: StackSpec,
): ReadonlyMap<string, readonly { readonly value: string; readonly label: string }[]> {
  const choices = new Map<string, readonly { readonly value: string; readonly label: string }[]>()
  for (const card of spec.cards) {
    walkBlockTree(card.blocks, (block) => {
      if (block.kind === 'form') {
        for (const field of block.fields) {
          if (field.kind === 'switch') {
            choices.set(`state:${field.stateKey}`, [
              { value: 'true', label: 'On (true)' },
              { value: 'false', label: 'Off (false)' },
            ])
          } else if (field.options && field.options.length > 0) {
            choices.set(
              `state:${field.stateKey}`,
              field.options.map((opt) => ({
                value: opt.value,
                label: opt.label === opt.value ? opt.value : `${opt.label} (${opt.value})`,
              })),
            )
          }
        }
      }
    })
  }
  return choices
}

function formatRuleSummary(
  mode: 'and' | 'or',
  clauses: readonly ParsedClause[],
  fieldOptions: readonly { readonly value: string; readonly label: string }[],
): string {
  const joiner = mode === 'or' ? ' OR ' : ' AND '
  return clauses
    .map((clause) => {
      if (clause.op === 'hasRole') {
        const roleName = clause.compareValue.trim() || '*ALL'
        return `Operator has JDE role "${roleName}"`
      }
      if (clause.op === 'hasEntitlement') {
        const entitlement = clause.compareValue.trim() || 'RECEIVING'
        return `Operator has entitlement "${entitlement}"`
      }
      if (clause.op === 'tagGood') {
        const tagKey = clause.compareValue.trim() || 'plcTag1'
        return `PLC tag "${tagKey}" quality is Good`
      }
      const rawLabel =
        fieldOptions.find((opt) => opt.value === clause.ref)?.label ??
        clause.ref.replace(/^(state|item|user):/, '')
      const fieldName = rawLabel.replace(/\s*\([^)]*\)$/, '')
      const opText = CLAUSE_SUMMARY_OP[clause.op]
      if (clause.op === 'empty' || clause.op === 'nonEmpty') {
        return `${fieldName} ${opText}`
      }
      const val = clause.compareValue.trim() ? `"${clause.compareValue}"` : '…'
      return `${fieldName} ${opText} ${val}`
    })
    .join(joiner)
}

function matchValueLabel(op: ClauseOp): string {
  if (op === 'hasRole') {
    return 'JD Edwards role name (F95921)'
  }
  if (op === 'hasEntitlement') {
    return 'Workflow entitlement code'
  }
  return op === 'tagGood' ? 'Declared PLC tag key (spec.tags)' : 'Match value'
}

function matchValuePlaceholder(op: ClauseOp): string {
  if (op === 'hasRole') {
    return 'e.g. AR_MGR, BUYER, CNC_ADMIN'
  }
  if (op === 'hasEntitlement') {
    return 'e.g. RECEIVING, PICK_PACK, CYCLE_COUNT'
  }
  return op === 'tagGood' ? 'e.g. scaleWeight, lineRunning' : 'e.g. C1, JPD920, 10000'
}

function renderMatchValueControl(options: {
  readonly id: string
  readonly clause: ParsedClause
  readonly choices?: readonly { readonly value: string; readonly label: string }[] | undefined
  readonly onChange: (value: string) => void
}): RemixNode {
  const { id, clause, choices, onChange } = options
  const useChoices = (clause.op === 'eq' || clause.op === 'ne') && choices && choices.length > 0
  if (useChoices) {
    const pickerOptions = [{ value: '', label: 'Choose value…' }, ...choices]
    if (clause.compareValue !== '' && !choices.some((c) => c.value === clause.compareValue)) {
      pickerOptions.push({ value: clause.compareValue, label: clause.compareValue })
    }
    return (
      <SelectField
        id={id}
        label="Match value"
        value={clause.compareValue}
        options={pickerOptions}
        onChange={onChange}
      />
    )
  }
  return (
    <TextField
      id={id}
      label={matchValueLabel(clause.op)}
      value={clause.compareValue}
      placeholder={matchValuePlaceholder(clause.op)}
      onChange={onChange}
    />
  )
}

function renderClauseEditor(options: {
  readonly idPrefix: string
  readonly index: number
  readonly clause: ParsedClause
  readonly fieldOptions: readonly { readonly value: string; readonly label: string }[]
  readonly choiceMap: ReadonlyMap<
    string,
    readonly { readonly value: string; readonly label: string }[]
  >
  readonly canRemove: boolean
  readonly onUpdate: (next: ParsedClause) => void
  readonly onRemove: () => void
}): RemixNode {
  const { idPrefix, index, clause, fieldOptions, choiceMap, canRemove, onUpdate, onRemove } =
    options
  const hasRef = fieldOptions.some((opt) => opt.value === clause.ref)
  const selectOptions =
    hasRef || clause.ref === ''
      ? fieldOptions
      : [{ value: clause.ref, label: clause.ref }, ...fieldOptions]
  const needsCompare = clause.op !== 'empty' && clause.op !== 'nonEmpty'

  return (
    <div key={index} mix={clauseCard}>
      <div mix={clauseTop}>
        <span mix={clauseIndex}>{`Condition ${index + 1}`}</span>
        {canRemove ? (
          <button
            type="button"
            aria-label={`Remove condition ${index + 1}`}
            mix={[clauseRemoveBtn, on('click', onRemove)]}
          >
            <Icon name="trash" size={13} />
          </button>
        ) : null}
      </div>
      {clause.op === 'hasRole' ||
      clause.op === 'hasEntitlement' ||
      clause.op === 'tagGood' ? null : (
        <SelectField
          id={`${idPrefix}-c${index}-field`}
          label="Value to check"
          value={clause.ref}
          options={selectOptions}
          onChange={(ref) => onUpdate({ ...clause, ref })}
        />
      )}
      <SelectField
        id={`${idPrefix}-c${index}-op`}
        label="Comparison"
        value={clause.op}
        options={CLAUSE_OPS}
        onChange={(value) => {
          if (isClauseOp(value)) {
            onUpdate({ ...clause, op: value })
          }
        }}
      />
      {needsCompare
        ? renderMatchValueControl({
            id: `${idPrefix}-c${index}-val`,
            clause,
            choices: choiceMap.get(clause.ref),
            onChange: (compareValue) => onUpdate({ ...clause, compareValue }),
          })
        : null}
    </div>
  )
}

/** Visual rule builder for `visible`, `disabled`, and `rowActionDisabled` supporting `$state`, `$user`, `$item`, numeric comparisons, and AND/OR clauses. */
export function renderPredicateRuleEditor(options: {
  readonly idPrefix: string
  readonly label: string
  readonly noneLabel: string
  readonly predicate: PredicateExpr | undefined
  readonly spec: StackSpec
  readonly itemColumns?: readonly TableColumnSpec[] | undefined
  readonly onChange: (next: PredicateExpr | undefined) => void
}): RemixNode {
  const parsed = parseRuleGroup(options.predicate)
  const bindable = collectBindableValues(options.spec, options.itemColumns).filter(
    (entry): entry is BindableValueOption & { readonly ruleRef: string } =>
      entry.ruleRef !== undefined,
  )
  const fieldOptions = bindable.map((opt) => ({ value: opt.ruleRef, label: opt.label }))
  const choiceMap = collectFieldChoiceMap(options.spec)
  const defaultRef = fieldOptions[0]?.value ?? 'state:selectedRow'

  if (parsed.mode === 'custom') {
    return (
      <div mix={ruleBox}>
        <div mix={ruleHeader}>
          <span mix={ruleLabel}>{options.label}</span>
          <Button size="sm" variant="ghost" onPress={() => options.onChange(undefined)}>
            Clear rule
          </Button>
        </div>
        <p mix={[muted, ruleHint]}>
          Uses a custom JSON rule. Clear it to switch to the visual rule builder.
        </p>
      </div>
    )
  }

  let modeValue: 'none' | 'single' | 'and' | 'or' = 'none'
  if (parsed.mode !== 'none') {
    modeValue = parsed.clauses.length > 1 ? parsed.mode : 'single'
  }

  return (
    <div mix={ruleBox}>
      <SelectField
        id={`${options.idPrefix}-mode`}
        label={options.label}
        value={modeValue}
        options={[
          { value: 'none', label: options.noneLabel },
          { value: 'single', label: 'When a condition matches…' },
          { value: 'and', label: 'When ALL conditions match (AND)' },
          { value: 'or', label: 'When ANY condition matches (OR)' },
        ]}
        onChange={(value) => {
          if (value === 'none') {
            options.onChange(undefined)
            return
          }
          const existing = parsed.mode === 'none' ? [] : parsed.clauses
          const seed: ParsedClause = existing[0] ?? {
            op: 'nonEmpty',
            ref: defaultRef,
            compareValue: '',
          }
          if (value === 'single') {
            options.onChange(buildClausePredicate(seed))
            return
          }
          const nextClauses =
            existing.length >= 2
              ? existing
              : [seed, { op: 'eq' as const, ref: defaultRef, compareValue: '' }]
          options.onChange(buildRuleGroupPredicate(value === 'or' ? 'or' : 'and', nextClauses))
        }}
      />
      {parsed.mode !== 'none' ? (
        <>
          <p
            mix={ruleSummaryBox}
          >{`Matches when ${formatRuleSummary(parsed.mode, parsed.clauses, fieldOptions)}`}</p>
          {parsed.clauses.map((clause, index) =>
            renderClauseEditor({
              idPrefix: options.idPrefix,
              index,
              clause,
              fieldOptions,
              choiceMap,
              canRemove: parsed.clauses.length > 1,
              onUpdate: (nextClause) =>
                options.onChange(
                  buildRuleGroupPredicate(
                    parsed.mode,
                    parsed.clauses.map((c, i) => (i === index ? nextClause : c)),
                  ),
                ),
              onRemove: () =>
                options.onChange(
                  buildRuleGroupPredicate(
                    parsed.mode,
                    parsed.clauses.filter((_, i) => i !== index),
                  ),
                ),
            }),
          )}
          <Button
            size="sm"
            variant="ghost"
            onPress={() =>
              options.onChange(
                buildRuleGroupPredicate(parsed.mode, [
                  ...parsed.clauses,
                  { op: 'eq', ref: defaultRef, compareValue: '' },
                ]),
              )
            }
          >
            + Add condition
          </Button>
        </>
      ) : null}
    </div>
  )
}

const pickerRow = css({ display: 'flex', justifyContent: 'flex-end' })
const ruleBox = css({
  display: 'grid',
  gap: '8px',
  paddingTop: '8px',
  borderTop: `1px solid ${color.border}`,
})
const ruleHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const ruleLabel = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.text })
const ruleHint = css({ margin: 0, fontSize: typeScale.xs, lineHeight: 1.4 })
const ruleSummaryBox = css({
  margin: 0,
  padding: '6px 9px',
  borderRadius: '5px',
  background: color.brandTint,
  color: color.brandHover,
  fontSize: typeScale.xxs,
  fontWeight: 500,
  lineHeight: 1.4,
})
const clauseCard = css({
  display: 'grid',
  gap: '6px',
  padding: '8px',
  borderRadius: '5px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const clauseTop = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
})
const clauseIndex = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
})
const clauseRemoveBtn = css({
  appearance: 'none',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  width: '24px',
  height: '24px',
  borderRadius: '4px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  '&:hover': { background: color.dangerTint, color: color.dangerText },
})
const livePreviewChip = css({
  margin: '2px 0 0',
  padding: '4px 8px',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  display: 'flex',
  alignItems: 'baseline',
  gap: '6px',
  fontSize: typeScale.xxs,
  lineHeight: 1.4,
})
const livePreviewLabel = css({
  fontWeight: 600,
  color: color.textSecondary,
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
  flexShrink: 0,
})
const livePreviewValue = css({
  fontFamily: font.mono,
  color: color.text,
  overflowWrap: 'anywhere',
})
const unknownBindingWarn = css({
  margin: '2px 0 0',
  padding: '4px 8px',
  borderRadius: '4px',
  background: color.warningTint,
  color: color.warning,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  lineHeight: 1.4,
})
