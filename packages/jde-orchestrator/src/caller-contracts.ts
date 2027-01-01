import {
  resolveCallerMappings,
  type CallerMappingResolution,
  type CallerRegistryV1,
  type OrchestrationCatalogTarget,
} from './caller-registry.ts'
import {
  diffOrchestrationDocuments,
  serializeOrchestrationMetadata,
  type OrchestrationDiffEntry,
  type OrchestrationDocument,
} from './graph-ir.ts'

/** One expected value. `path` is dotted, and a `*` segment means every element of an array. @public */
export interface CallerResponseFieldV1 {
  readonly path: string
  readonly required: boolean
  readonly type?: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null' | undefined
  readonly const?: string | number | boolean | null | undefined
  readonly enum?: readonly (string | number | boolean | null)[] | undefined
}

/** Structural Standard Schema v1 properties. Only synchronous results are accepted. @public */
export interface CallerResponseValidator {
  readonly version: 1
  readonly vendor: string
  readonly validate: (value: unknown) => unknown
}

/** The part of a response one caller reads. Response fields it does not list are ignored. @public */
export interface CallerResponseContractV1 {
  readonly id: string
  readonly fields: readonly CallerResponseFieldV1[]
  readonly '~standard'?: CallerResponseValidator | undefined
}

/** @public */
export type CallerFixture = Readonly<{ id: string; contractId: string; payload: unknown }>

/** The contracts and candidate responses of one registry caller. @public */
export interface CallerContractSet {
  readonly callerId: string
  readonly contracts: readonly CallerResponseContractV1[]
  readonly fixtureSets: readonly Readonly<{ id: string; fixtures: readonly CallerFixture[] }>[]
}

/** `path` is the failing place in the response, with an index for each `*`. @public */
export interface CallerContractFailure {
  readonly callerId: string
  readonly contractId: string
  readonly fixtureSetId: string
  readonly fixtureId: string
  readonly code: 'missing' | 'empty' | 'type' | 'const' | 'enum' | 'validator' | 'unknown-contract'
  readonly path: string
  readonly reason: string
}

/** @public */
export type CallerContractStatus = 'pass' | 'fail' | 'not-run'

/** @public */
export interface CallerFixtureResult {
  readonly fixtureSetId: string
  readonly fixtureId: string
  readonly status: CallerContractStatus
  readonly failures: readonly CallerContractFailure[]
}

/** @public */
export interface CallerContractResult {
  readonly contractId: string
  readonly status: CallerContractStatus
  readonly notRunReason?: 'no-fixtures' | 'no-contract' | undefined
  readonly fixtures: readonly CallerFixtureResult[]
}

/** @public */
export interface CallerContractReport {
  readonly callerId: string
  readonly status: CallerContractStatus
  readonly contracts: readonly CallerContractResult[]
  readonly failures: readonly CallerContractFailure[]
}

/** A failed contract is `breaking`, a change to what the caller sends or reads `affected`. @public */
export interface CallerImpact extends Omit<CallerContractReport, 'status'> {
  readonly status: 'breaking' | 'affected' | 'unaffected' | 'unknown'
  /** Present exactly when the status is `unknown`. */
  readonly unknownReason?:
    | Extract<CallerMappingResolution, { kind: 'unresolved' }>['reason']
    | 'ambiguous'
    | 'orchestration-not-in-catalog'
    | 'contracts-not-run'
  readonly mapping: CallerMappingResolution
  readonly diffs: readonly OrchestrationDiffEntry[]
}

/** @public */
export interface CallerImpactReport {
  readonly registryId: string
  readonly omwObjectName: string
  readonly changes: readonly OrchestrationDiffEntry[]
  readonly callers: readonly CallerImpact[]
}

type Test = (value: unknown) => boolean
type Rules = Readonly<Record<string, Test>>
type Row = Readonly<Record<string, unknown>>

const isObject = (value: unknown): value is object => value !== null && typeof value === 'object'
const ownItems = (list: readonly unknown[]): unknown[] =>
  Array.from({ length: list.length }, (_, i) => (Object.hasOwn(list, i) ? list[i] : undefined))

function frozenCopy<T>(value: T): T {
  if (Array.isArray(value)) {
    return Object.freeze(ownItems(value).map(frozenCopy)) as T
  }
  if (isObject(value)) {
    const entries = Object.entries(value).map(([key, item]) => [key, frozenCopy(item as unknown)])
    return Object.freeze(Object.fromEntries(entries)) as T
  }
  return value
}

const text: Test = (v) => typeof v === 'string' && v.trim() !== ''
const filled: Test = (v) => Array.isArray(v) && v.length > 0
const constant: Test = (v) =>
  v === null || /^(string|boolean)$/.test(typeof v) || Number.isFinite(v)
const unsafeSegment = /^(?:__proto__|constructor|prototype|)$|^\s|\s$|[[\]]|.\*|\*./
const valueTypes: readonly unknown[] = ['string', 'number', 'boolean', 'object', 'array', 'null']
function optional(test: Test): Test {
  return (v) => v === undefined || test(v)
}
const fieldRules: Rules = {
  path: (v) => typeof v === 'string' && !v.split('.').some((part) => unsafeSegment.test(part)),
  required: (v) => typeof v === 'boolean',
  type: optional((v) => valueTypes.includes(v)),
  const: optional(constant),
  enum: optional((v) => filled(v) && ownItems(v as unknown[]).every(constant)),
}
const hook: Test = (v) => {
  const { version, vendor, validate } = (v ?? {}) as Partial<CallerResponseValidator>
  return version === 1 && text(vendor) && typeof validate === 'function'
}
const contractRules = { id: text, fields: Array.isArray, '~standard': optional(hook) }
const fixtureRules: Rules = { id: text, contractId: text, payload: (v) => v !== undefined }

/** Throws one error naming every defect, so an invalid contract can never count as passing. */
function assertContractSets(raw: unknown): void {
  const errors: string[] = []
  function each(value: unknown, at: string, rules: Rules, visit?: (row: Row, at: string) => void) {
    const seen = new Set<unknown>()
    for (const [index, item] of ownItems(Array.isArray(value) ? value : []).entries()) {
      const path = `${at}[${index}]`
      const entry = isObject(item) ? item : {}
      const row: Row = Object.fromEntries(Object.entries(entry))
      const extra = Reflect.ownKeys(entry).filter((key) => !Object.hasOwn(rules, key))
      const bad = Object.keys(rules).filter((key) => !rules[key]?.(row[key]))
      errors.push(...[...extra, ...bad].map((key) => `${path}.${String(key)} is not valid`))
      const id = row['callerId'] ?? row['id']
      if (text(id) && seen.has(id)) {
        errors.push(`${path} repeats the ID ${JSON.stringify(id)}`)
      }
      seen.add(id)
      visit?.(row, path)
    }
  }
  const setRules = { callerId: text, contracts: Array.isArray, fixtureSets: Array.isArray }
  each(raw, '$', setRules, (set, at) => {
    each(set['contracts'], `${at}.contracts`, contractRules, (contract, path) => {
      each(contract['fields'], `${path}.fields`, fieldRules)
      if (!filled(contract['fields']) && contract['~standard'] === undefined) {
        errors.push(`${path} needs a field or a validator`)
      }
    })
    each(set['fixtureSets'], `${at}.fixtureSets`, { id: text, fixtures: filled }, (group, path) =>
      each(group['fixtures'], `${path}.fixtures`, fixtureRules),
    )
  })
  if (errors.length || !Array.isArray(raw)) {
    throw new TypeError(`Invalid caller contracts: ${errors.join('; ') || 'expected an array'}`)
  }
}

type Fail = (code: CallerContractFailure['code'], path: string, reason: string) => void
const typeName = (v: unknown) => (v === null && 'null') || (Array.isArray(v) && 'array') || typeof v

function checkField(field: CallerResponseFieldV1, payload: unknown, fail: Fail): void {
  const { path, required, type, const: only, enum: allowed } = field
  const segments = path.split('.')
  function checkValue(value: unknown, at: string): void {
    if (type !== undefined && typeName(value) !== type) {
      fail('type', at, `Expected ${type}, received ${typeName(value)}.`)
    } else if (only !== undefined && value !== only) {
      fail('const', at, `Expected the value ${JSON.stringify(only)}.`)
    } else if (allowed && !allowed.some((item) => item === value)) {
      fail('enum', at, `Expected one of ${JSON.stringify(allowed)}.`)
    }
  }
  function visit(value: unknown, done: readonly string[]): void {
    const at = done.join('.')
    const segment = segments[done.length]
    const container = segment === '*' ? 'array' : 'object'
    if (value === undefined) {
      const missing = [...done, ...segments.slice(done.length)].join('.')
      return required ? fail('missing', missing, 'The required value is missing.') : undefined
    }
    if (segment === undefined) {
      return checkValue(value, at)
    }
    if (typeName(value) !== container && !(Array.isArray(value) && /^\d+$/.test(segment))) {
      fail('type', at, `Expected ${container}, received ${typeName(value)}.`)
    } else if (segment !== '*') {
      visit(Object.getOwnPropertyDescriptor(value, segment)?.value, [...done, segment])
    } else if (filled(value)) {
      ownItems(value as unknown[]).forEach((item, index) => visit(item, [...done, String(index)]))
    } else if (required) {
      fail('empty', at, 'The array needs at least one element.')
    }
  }
  visit(payload, [])
}

const SYNC_ERR = 'The validator did not return a synchronous Standard Schema result.'
const noop = () => undefined
const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  (isObject(v) || typeof v === 'function') && typeof (v as Row)['then'] === 'function'
const issuePath = (path: unknown): string =>
  Array.isArray(path)
    ? path.map((part) => String(isObject(part) && 'key' in part ? part.key : part)).join('.')
    : ''

function runValidator(hook: CallerResponseValidator, payload: unknown, fail: Fail): void {
  try {
    const result = hook.validate(payload)
    if (isThenable(result)) {
      result.then(noop, noop)
      return fail('validator', '', SYNC_ERR)
    }
    const issues = isObject(result) ? (result as Row)['issues'] : undefined
    if (filled(issues)) {
      for (const { message, path = [] } of issues as { message: unknown; path?: unknown[] }[]) {
        fail('validator', issuePath(path), String(message))
      }
    } else if (issues !== undefined || !isObject(result) || !Object.hasOwn(result, 'value')) {
      fail('validator', '', SYNC_ERR)
    }
  } catch (error) {
    fail('validator', '', `The validator failed: ${String(error)}`)
  }
}

function summarize(items: readonly { status: CallerContractStatus }[]): CallerContractStatus {
  const worst = (['fail', 'not-run'] as const).find((s) => items.some((item) => item.status === s))
  return worst ?? (items.length ? 'pass' : 'not-run')
}

function runSet(set: CallerContractSet, declared: readonly string[]): CallerContractReport {
  const { callerId } = set
  const known = new Map(set.contracts.map((contract) => [contract.id, contract]))
  function runFixture(fixtureSetId: string, { id: fixtureId, contractId, payload }: CallerFixture) {
    const source = { callerId, contractId, fixtureSetId, fixtureId }
    const failures: CallerContractFailure[] = []
    const fail: Fail = (code, path, reason) => void failures.push({ ...source, code, path, reason })
    const contract = known.get(contractId)
    const copy = frozenCopy(payload)
    contract?.fields.forEach((field) => checkField(field, copy, fail))
    if (contract?.['~standard']) {
      runValidator(contract['~standard'], copy, fail)
    }
    if (!contract) {
      fail('unknown-contract', '', `No contract has the ID ${JSON.stringify(contractId)}.`)
    }
    return { fixtureSetId, fixtureId, status: failures.length ? 'fail' : 'pass', failures } as const
  }
  const fixtures = set.fixtureSets.flatMap((s) => s.fixtures.map((f) => [s.id, f] as const))
  const ids = new Set([...known.keys(), ...declared, ...fixtures.map(([, f]) => f.contractId)])
  const contracts = [...ids].map((contractId): CallerContractResult => {
    const bound = fixtures.filter(([, fixture]) => fixture.contractId === contractId)
    const results = bound.map(([setId, fixture]) => runFixture(setId, fixture))
    const notRunReason = known.has(contractId) ? 'no-fixtures' : 'no-contract'
    const gap = bound.length ? {} : ({ notRunReason } as const)
    return { contractId, status: summarize(results), ...gap, fixtures: results }
  })
  const failures = contracts.flatMap((result) => result.fixtures.flatMap((run) => run.failures))
  return { callerId, status: summarize(contracts), contracts, failures }
}

/** Run every fixture of every caller against its own contract. Throws on invalid input. @public */
export function validateCallerContracts(
  sets: readonly CallerContractSet[],
): readonly CallerContractReport[] {
  assertContractSets(sets)
  return frozenCopy(sets.map((set) => runSet(set, [])))
}

type Reads = (names: readonly (string | undefined)[]) => boolean
const PATH_TOKEN = /(?:^|\.)([^.[\]]+)|\[(\d+|"(?:[^"\\]|\\.)*")\]/g
const STEP_BRANCHES = [
  ['trueActions', 'true'],
  ['falseActions', 'false'],
] as const
const trimText = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

function storedStepId(item: Row): string | undefined {
  for (const id of [item['stepId'], item['id']]) {
    if (typeof id === 'number' || (typeof id === 'string' && id !== '')) {
      return String(id)
    }
  }
  return undefined
}

function collectReservedStepIds(raw: unknown, out: Set<string>): void {
  if (!Array.isArray(raw)) {
    return
  }
  for (const item of raw) {
    if (!isObject(item)) {
      continue
    }
    const row = item as Row
    const id = storedStepId(row)
    if (id !== undefined) {
      out.add(id)
    }
    collectReservedStepIds(row['trueActions'], out)
    collectReservedStepIds(row['falseActions'], out)
  }
}

function stepIds(list: readonly unknown[]): readonly string[] {
  const reserved = new Set<string>()
  collectReservedStepIds(list, reserved)
  return list.map((item, i) => {
    const stored = isObject(item) ? storedStepId(item as Row) : undefined
    if (stored !== undefined) {
      return stored
    }
    let key = `step_${i + 1}`
    while (reserved.has(key)) {
      key += '_'
    }
    reserved.add(key)
    return key
  })
}

function collectOutputAliases(raws: readonly Row[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>()
  const recordRow = (scope: readonly (string | number)[], row: Row, isRootOut = false): void => {
    const idKeys = isRootOut ? ['name', 'alias'] : ['name', 'outputName', 'variableName', 'id']
    const exposedKeys = isRootOut
      ? ['name', 'alias']
      : ['name', 'outputName', 'variableName', 'alias']
    const key = idKeys.map((k) => trimText(row[k])).find(Boolean)
    if (!key) {
      return
    }
    const id = JSON.stringify([...scope, key])
    const set = map.get(id) ?? new Set<string>([key])
    for (const k of exposedKeys) {
      const val = trimText(row[k])
      if (val !== '') {
        set.add(val)
      }
    }
    map.set(id, set)
  }
  const visitMappingPart = (scope: readonly (string | number)[], value: unknown): void => {
    if (Array.isArray(value)) {
      return value.forEach((item) => isObject(item) && recordRow(scope, item as Row))
    }
    if (!isObject(value)) {
      return
    }
    const obj = value as Row
    if (obj['outputMappings'] !== undefined) {
      visitMappingPart([...scope, 'outputMappings'], obj['outputMappings'])
    }
    if (obj['ruleOutputMapping'] !== undefined) {
      const rm = obj['ruleOutputMapping']
      const rows = Array.isArray(rm) ? rm : [rm]
      rows.forEach(
        (item) => isObject(item) && recordRow([...scope, 'ruleOutputMapping'], item as Row),
      )
    }
    for (const key of ['formOutputMappings', 'gridOutputMappings'] as const) {
      if (Array.isArray(obj[key])) {
        ;(obj[key] as unknown[]).forEach((slot, i) => visitMappingPart([...scope, key, i], slot))
      }
    }
  }
  const visitSteps = (scope: readonly (string | number)[], raw: unknown): void => {
    if (!Array.isArray(raw)) {
      return
    }
    const ids = stepIds(raw)
    raw.forEach((item, i) => {
      if (!isObject(item)) {
        return
      }
      const step = item as Row
      const stepScope = [...scope, ids[i] ?? `step_${i + 1}`]
      if (step['outputMappings'] !== undefined) {
        visitMappingPart([...stepScope, 'outputMappings'], step['outputMappings'])
      }
      for (const [wireKey, diffKey] of STEP_BRANCHES) {
        visitSteps([...stepScope, diffKey], step[wireKey])
      }
    })
  }
  for (const raw of raws) {
    const rootOut = Array.isArray(raw['outputs']) ? raw['outputs'] : raw['outputMappings']
    if (Array.isArray(rootOut)) {
      rootOut.forEach((item) => isObject(item) && recordRow(['outputs'], item as Row, true))
    }
    if (Array.isArray(raw['outputs']) && Array.isArray(raw['outputMappings'])) {
      ;(raw['outputMappings'] as unknown[]).forEach(
        (item) => isObject(item) && recordRow(['outputMappings'], item as Row, true),
      )
    }
    for (const [wireKey, diffKey] of [
      ['outputList', 'outputList'],
      ['inputsToOutputMappings', 'inputsToOutputMappings'],
      ['variablesToOutputMappings', 'variablesToOutputMappings'],
      ['systemValuesToOutputMappings', 'systemValuesToOutputMappings'],
    ] as const) {
      if (Array.isArray(raw[wireKey])) {
        ;(raw[wireKey] as unknown[]).forEach(
          (item) => isObject(item) && recordRow([diffKey], item as Row),
        )
      }
    }
    visitSteps(
      ['steps'],
      Array.isArray(raw['orchestrationSteps']) ? raw['orchestrationSteps'] : raw['steps'],
    )
  }
  return map
}

interface PathToken {
  readonly value: string | number
  readonly quoted: boolean
}

function parseDiffPath(path: string): readonly PathToken[] {
  const tokens: PathToken[] = []
  let pos = 0
  while (pos < path.length) {
    PATH_TOKEN.lastIndex = pos
    const match = PATH_TOKEN.exec(path)
    if (!match || match.index !== pos) {
      return []
    }
    pos = PATH_TOKEN.lastIndex
    if (match[1] !== undefined) {
      tokens.push({ value: match[1], quoted: false })
    } else if (match[2]?.startsWith('"')) {
      tokens.push({ value: String(JSON.parse(match[2])), quoted: true })
    } else if (match[2] !== undefined) {
      tokens.push({ value: Number(match[2]), quoted: false })
    }
  }
  return tokens
}

interface ParsedInOut {
  readonly isInput: boolean
  readonly scope: readonly (string | number)[]
  readonly name: string | undefined
  readonly index?: number | undefined
  readonly field: string
}

const ROOT_OUT_GROUPS = new Set([
  'outputs',
  'outputList',
  'outputMappings',
  'inputsToOutputMappings',
  'variablesToOutputMappings',
  'systemValuesToOutputMappings',
])
const MAPPING_SUB = new Set([
  'outputMappings',
  'ruleOutputMapping',
  'formOutputMappings',
  'gridOutputMappings',
])
const isKw = (tok: PathToken | undefined, ...names: string[]): boolean =>
  tok !== undefined && !tok.quoted && typeof tok.value === 'string' && names.includes(tok.value)

function makeParsed(
  isInput: boolean,
  scope: readonly (string | number)[],
  tokens: readonly PathToken[],
  index: number,
): ParsedInOut {
  const tok = tokens[index]
  if (isKw(tok, 'wire')) {
    return { isInput, scope, name: undefined, field: '.wire' }
  }
  const name = typeof tok?.value === 'string' ? tok.value : undefined
  const rowIndex = typeof tok?.value === 'number' ? tok.value : undefined
  const next = tokens[index + 1]
  const field = next !== undefined ? `.${String(next.value)}` : ''
  return { isInput, scope, name, index: rowIndex, field }
}

function descendMappingContainer(
  scope: (string | number)[],
  tokens: readonly PathToken[],
  start: number,
): ParsedInOut {
  let i = start
  while (i < tokens.length) {
    const cur = tokens[i]
    if (isKw(cur, 'wire')) {
      return { isInput: false, scope, name: undefined, field: '.wire' }
    }
    if (isKw(cur, 'outputMappings', 'ruleOutputMapping')) {
      scope.push(cur?.value as string)
      return makeParsed(false, scope, tokens, i + 1)
    }
    if (!isKw(cur, 'formOutputMappings', 'gridOutputMappings')) {
      return makeParsed(false, scope, tokens, i)
    }
    scope.push(cur?.value as string)
    i += 1
    if (typeof tokens[i]?.value === 'number') {
      scope.push(tokens[i]?.value as number)
      i += 1
    }
    if (!isKw(tokens[i], ...MAPPING_SUB, 'wire')) {
      const next = tokens[i]
      return {
        isInput: false,
        scope,
        name: undefined,
        field: next ? `.${String(next.value)}` : '',
      }
    }
  }
  return { isInput: false, scope, name: undefined, field: '' }
}

function parseStepOutputPath(tokens: readonly PathToken[], start: number): ParsedInOut | undefined {
  const scope: (string | number)[] = ['steps']
  let i = start + 1
  const opaqueIfMapping = (from: number): ParsedInOut | undefined =>
    tokens.slice(from).some((t) => isKw(t, ...MAPPING_SUB))
      ? { isInput: false, scope, name: undefined, field: '.wire' }
      : undefined
  if (typeof tokens[i]?.value !== 'string') {
    return opaqueIfMapping(i)
  }
  scope.push(tokens[i]?.value as string)
  i += 1
  while (isKw(tokens[i], 'true', 'false') && typeof tokens[i + 1]?.value === 'string') {
    scope.push(tokens[i]?.value as string, tokens[i + 1]?.value as string)
    i += 2
  }
  if (isKw(tokens[i], 'wire', 'true', 'false', 'trueActions', 'falseActions')) {
    return opaqueIfMapping(i + 1)
  }
  if (!isKw(tokens[i], 'outputMappings')) {
    return undefined
  }
  scope.push('outputMappings')
  return descendMappingContainer(scope, tokens, i + 1)
}

function parseInOutPath(path: string): ParsedInOut | undefined {
  const tokens = parseDiffPath(path)
  const start = isKw(tokens[0], 'wire') ? 1 : 0
  const rootTok = tokens[start]
  if (!rootTok || rootTok.quoted || typeof rootTok.value !== 'string') {
    return undefined
  }
  const root = rootTok.value
  if (root === 'inputs' || root === 'inputTypes') {
    return makeParsed(true, [root], tokens, start + 1)
  }
  if (ROOT_OUT_GROUPS.has(root)) {
    return makeParsed(false, [root], tokens, start + 1)
  }
  return root === 'steps' || root === 'orchestrationSteps'
    ? parseStepOutputPath(tokens, start)
    : undefined
}

const ARRAY_INDEX = /^\d+$/
const splitPath = (path: string): readonly string[] =>
  path.replace(/\[(\d*|\*)\]/g, (_, n: string) => (n && n !== '*' ? `.${n}` : '.*')).split('.')
const segMatches = (contractSeg: string, outputSeg: string): boolean =>
  contractSeg === outputSeg ||
  (contractSeg === '*' && (outputSeg === '*' || ARRAY_INDEX.test(outputSeg))) ||
  (outputSeg === '*' && ARRAY_INDEX.test(contractSeg))
const pathsOverlap = (a: readonly string[], b: readonly string[]): boolean =>
  a.length > 0 && b.length > 0 && a.every((seg, i) => i >= b.length || segMatches(seg, b[i] ?? ''))
const outputNames = (
  scope: readonly (string | number)[],
  name: string,
  field: string,
  entry: OrchestrationDiffEntry,
  aliases: ReadonlyMap<string, ReadonlySet<string>>,
): readonly (string | undefined)[] => [
  ...(aliases.get(JSON.stringify([...scope, name])) ?? [name]),
  ...(field === '.alias' ? [entry.before, entry.after] : []),
]
function isRequiredInputRow(row: unknown): boolean {
  if (!isObject(row)) {
    return true
  }
  const req = (row as Row)['required']
  return req === true || req === 'true'
}

function inputImpact(
  kind: OrchestrationDiffEntry['kind'],
  parsed: ParsedInOut,
  after: OrchestrationDocument,
  afterRaw: Row,
): boolean {
  if (kind !== 'added' || parsed.field !== '') {
    return true
  }
  if (parsed.name !== undefined) {
    return after.inputs.some((i) => i.name.trim() === parsed.name && i.required === true)
  }
  const rawList = afterRaw[String(parsed.scope[0])]
  return Array.isArray(rawList) && parsed.index !== undefined
    ? isRequiredInputRow(rawList[parsed.index])
    : true
}

/** Whether a change touches the inputs every caller sends, or an output this caller reads. */
function correlates(
  entry: OrchestrationDiffEntry,
  after: OrchestrationDocument,
  afterRaw: Row,
  aliases: ReadonlyMap<string, ReadonlySet<string>>,
  reads: Reads,
): boolean {
  const { kind, path } = entry
  const parsed = parseInOutPath(path)
  if (!parsed || kind === 'reordered') {
    return path === 'meta.name' || (kind === 'removed' && /^(?:wire\.)?\w*steps\b/i.test(path))
  }
  if (parsed.isInput) {
    return inputImpact(kind, parsed, after, afterRaw)
  }
  return (
    (kind !== 'added' || parsed.field !== '') &&
    (!parsed.name || reads(outputNames(parsed.scope, parsed.name, parsed.field, entry, aliases)))
  )
}

/** Attribute one orchestration change to every registered caller. Throws on invalid input. @public */
export function evaluateCallerImpact(input: {
  readonly before: OrchestrationDocument
  readonly after: OrchestrationDocument
  readonly registry: CallerRegistryV1
  readonly catalog: readonly OrchestrationCatalogTarget[]
  readonly contractSets: readonly CallerContractSet[]
}): CallerImpactReport {
  const { before, after, registry, catalog, contractSets } = input
  const { omwObjectName } = before
  assertContractSets(contractSets)
  const stray = contractSets.find((set) => !registry.callers.some((c) => c.id === set.callerId))
  if (stray) {
    throw new TypeError(`Caller ${stray.callerId} is not in the registry.`)
  }
  if (after.omwObjectName !== omwObjectName) {
    throw new TypeError('Compare two versions of the same orchestration.')
  }
  const changes = diffOrchestrationDocuments(before, after)
  const beforeRaw = serializeOrchestrationMetadata(before) as Row
  const afterRaw = serializeOrchestrationMetadata(after) as Row
  const aliases = collectOutputAliases([beforeRaw, afterRaw])
  const behavior = changes.some((entry) => entry.path !== 'meta.description')
  const listed = catalog.some((target) => target.omwObjectName === omwObjectName)

  function evaluate(mapping: CallerMappingResolution): CallerImpact {
    const { id: callerId, contractIds = [] } = mapping.caller
    const empty = { callerId, contracts: [], fixtureSets: [] }
    const set = contractSets.find((item) => item.callerId === callerId) ?? empty
    const { status: checks, ...report } = runSet(set, contractIds)
    // Without a complete list of declared paths, any output may be one this caller reads.
    const opaque =
      report.contracts.some((result) => result.notRunReason === 'no-contract') ||
      set.contracts.some((contract) => contract['~standard']) ||
      !set.contracts.length
    const paths = set.contracts.flatMap(({ fields }) => fields.map((f) => f.path.split('.')))
    const reads: Reads = (names) =>
      opaque ||
      names.some(
        (name) =>
          typeof name === 'string' &&
          name !== '' &&
          paths.some((p) => pathsOverlap(p, splitPath(name))),
      )
    const mapped = 'target' in mapping && mapping.target.omwObjectName === omwObjectName
    const diffs = changes.filter(
      (entry) => mapped && correlates(entry, after, afterRaw, aliases, reads),
    )

    function judge(): Pick<CallerImpact, 'status' | 'unknownReason'> {
      if (!('target' in mapping)) {
        const unknownReason = mapping.kind === 'ambiguous' ? mapping.kind : mapping.reason
        return { status: 'unknown', unknownReason }
      }
      if (!mapped) {
        return listed
          ? { status: 'unaffected' }
          : { status: 'unknown', unknownReason: 'orchestration-not-in-catalog' }
      }
      if (checks === 'fail') {
        return { status: 'breaking' }
      }
      if (behavior && !diffs.length && checks !== 'pass') {
        return { status: 'unknown', unknownReason: 'contracts-not-run' }
      }
      return { status: diffs.length ? 'affected' : 'unaffected' }
    }
    return { ...report, ...judge(), mapping, diffs }
  }
  const callers = resolveCallerMappings(registry, catalog).map(evaluate)
  return frozenCopy({ registryId: registry.registryId, omwObjectName, changes, callers })
}
