import type {
  LogicExtensionDoc,
  LogicExtensionStatement,
  LogicExtensionTableOp,
} from './component-codecs.ts'

// Pure static analyzer, tokenizer, and snippet library for JD Edwards Orchestrator Groovy
// scripts (`SREQ`/`CUSTOM` and Groovy `RULE`), plus a strict-CSP local dry-run simulator for
// JD Edwards Logic Extensions (`LEX`).

export type GroovyDiagnosticSeverity = 'error' | 'warning' | 'info'

export interface GroovyDiagnostic {
  readonly severity: GroovyDiagnosticSeverity
  readonly code: string
  readonly message: string
  readonly line?: number | undefined
}

export interface GroovyAnalysisReport {
  readonly valid: boolean
  readonly lineCount: number
  readonly detectedInputs: readonly string[]
  readonly detectedOutputs: readonly string[]
  readonly diagnostics: readonly GroovyDiagnostic[]
}

export interface GroovySnippet {
  readonly id: string
  readonly label: string
  readonly mode: 'custom_request' | 'rule' | 'both'
  readonly code: string
}

export const JDE_GROOVY_SNIPPETS: readonly GroovySnippet[] = [
  {
    id: 'main-entrypoint',
    label: 'main(orchAttr, inputMap)',
    mode: 'custom_request',
    code: [
      'import java.util.HashMap;',
      'import com.oracle.e1.common.OrchestrationAttributes;',
      '',
      'HashMap<String, Object> main(OrchestrationAttributes orchAttr, HashMap inputMap) {',
      '  HashMap<String, Object> returnMap = new HashMap<String, Object>();',
      '  String inputVal = inputMap.get("InputValue")?.toString()?.trim() ?: "";',
      '  orchAttr.writeDebug("Processing input: " + inputVal);',
      '  returnMap.put("Result", inputVal.toUpperCase());',
      '  return returnMap;',
      '}',
    ].join('\n'),
  },
  {
    id: 'json-transform',
    label: 'JsonSlurper Transform',
    mode: 'custom_request',
    code: [
      'import groovy.json.JsonSlurper;',
      'import java.util.HashMap;',
      '',
      'HashMap<String, Object> main(orchAttr, inputMap) {',
      '  def parsed = new JsonSlurper().parseText(inputMap.get("PayloadJson")?.toString() ?: "{}");',
      '  HashMap<String, Object> returnMap = new HashMap<String, Object>();',
      '  returnMap.put("ItemCount", parsed instanceof List ? parsed.size() : 1);',
      '  return returnMap;',
      '}',
    ].join('\n'),
  },
  {
    id: 'bigdecimal-math',
    label: 'BigDecimal Math',
    mode: 'both',
    code: [
      'BigDecimal qty = new BigDecimal((inputMap.get("Quantity") ?: "0").toString());',
      'BigDecimal unitPrice = new BigDecimal((inputMap.get("UnitPrice") ?: "0").toString());',
      'BigDecimal extended = qty.multiply(unitPrice).setScale(2, BigDecimal.ROUND_HALF_UP);',
      'returnMap.put("ExtendedAmount", extended);',
    ].join('\n'),
  },
  {
    id: 'debug-log',
    label: 'orchAttr.writeDebug',
    mode: 'both',
    code: 'orchAttr.writeDebug("JDE Orchestrator trace: " + inputMap.toString());',
  },
  {
    id: 'groovy-rule',
    label: 'Groovy Rule (Boolean)',
    mode: 'rule',
    code: [
      '// Return true to follow the TRUE branch, false for the FALSE branch.',
      'BigDecimal available = new BigDecimal((inputMap.get("AvailableQty") ?: "0").toString());',
      'BigDecimal requested = new BigDecimal((inputMap.get("RequestedQty") ?: "0").toString());',
      'String lotStatus = (inputMap.get("LotStatus") ?: "").toString().trim();',
      'return lotStatus.isEmpty() && available.compareTo(requested) >= 0;',
    ].join('\n'),
  },
]

const HAZARD_RULES: readonly {
  readonly code: string
  readonly severity: GroovyDiagnosticSeverity
  readonly pattern: RegExp
  readonly message: string
}[] = [
  {
    code: 'GRV_SYSTEM_EXIT',
    severity: 'error',
    pattern: /\bSystem\.exit\s*\(/,
    message: 'System.exit() terminates the EnterpriseOne AIS JVM. Remove before saving.',
  },
  {
    code: 'GRV_SHELL_EXEC',
    severity: 'error',
    pattern: /\b(Runtime\.getRuntime|ProcessBuilder)\b/,
    message: 'Spawning OS processes from AIS Groovy violates EnterpriseOne security boundaries.',
  },
  {
    code: 'GRV_THREAD_SLEEP',
    severity: 'warning',
    pattern: /\bThread\.sleep\s*\(/,
    message: 'Thread.sleep() blocks AIS worker threads and risks HTTP gateway timeouts.',
  },
  {
    code: 'GRV_FILE_IO',
    severity: 'warning',
    pattern: /\bnew\s+File\s*\(/,
    message: 'Direct server filesystem access is fragile across clustered AIS nodes.',
  },
  {
    code: 'GRV_HARDCODED_SECRET',
    severity: 'warning',
    pattern: /\b(password|passwd|apiKey|secretToken)\s*=\s*["'][^"']{4,}["']/i,
    message: 'Possible hardcoded credential detected. Use a JDE Connection UDO instead.',
  },
]

function stripCommentsAndStrings(source: string): string {
  return source
    .replaceAll(/\/\*[\s\S]*?\*\//g, (m) => m.replaceAll(/[^\n]/g, ' '))
    .replaceAll(/\/\/[^\n]*/g, '')
    .replaceAll(/"(?:\\.|[^"\\])*"/g, '""')
    .replaceAll(/'(?:\\.|[^'\\])*'/g, "''")
}

function checkBalancedDelimiters(stripped: string): GroovyDiagnostic | undefined {
  const stack: { readonly ch: string; readonly line: number }[] = []
  const pairs: Readonly<Record<string, string>> = { ')': '(', '}': '{', ']': '[' }
  let line = 1
  for (const ch of stripped) {
    if (ch === '\n') {
      line += 1
    } else if (ch === '(' || ch === '{' || ch === '[') {
      stack.push({ ch, line })
    } else if (ch === ')' || ch === '}' || ch === ']') {
      const top = stack.pop()
      if (!top || top.ch !== pairs[ch]) {
        return {
          severity: 'error',
          code: 'GRV_UNBALANCED_DELIM',
          message: `Unmatched closing "${ch}" on line ${line}.`,
          line,
        }
      }
    }
  }
  const unclosed = stack.pop()
  if (unclosed) {
    return {
      severity: 'error',
      code: 'GRV_UNCLOSED_DELIM',
      message: `Unclosed "${unclosed.ch}" opened on line ${unclosed.line}.`,
      line: unclosed.line,
    }
  }
  return undefined
}

function collectMatches(source: string, patterns: readonly RegExp[]): readonly string[] {
  const found = new Set<string>()
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const key = match[1]?.trim()
      if (key) {
        found.add(key)
      }
    }
  }
  return [...found]
}

function findLineNumber(source: string, pattern: RegExp): number | undefined {
  const lines = source.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    if (pattern.test(lines[i] ?? '')) {
      return i + 1
    }
  }
  return undefined
}

/** Runs static JDE Orchestrator Groovy contract & safety checks without executing code. */
export function analyzeJdeGroovyScript(
  script: string,
  mode: 'custom_request' | 'rule' = 'custom_request',
): GroovyAnalysisReport {
  const trimmed = script.trim()
  const lineCount = trimmed === '' ? 0 : script.split('\n').length
  const diagnostics: GroovyDiagnostic[] = []
  if (trimmed === '') {
    diagnostics.push({
      severity: 'warning',
      code: 'GRV_EMPTY',
      message: 'Script body is empty. Insert a JDE Groovy template to get started.',
    })
    return { valid: true, lineCount: 0, detectedInputs: [], detectedOutputs: [], diagnostics }
  }
  const stripped = stripCommentsAndStrings(script)
  const delimErr = checkBalancedDelimiters(stripped)
  if (delimErr) {
    diagnostics.push(delimErr)
  }
  if (mode === 'custom_request' && !/\bmain\s*\(/.test(stripped)) {
    diagnostics.push({
      severity: 'warning',
      code: 'GRV_MISSING_MAIN',
      message:
        'JDE Custom Requests typically define HashMap<String, Object> main(orchAttr, inputMap).',
    })
  }
  if (mode === 'rule' && !/\breturn\b/.test(stripped)) {
    diagnostics.push({
      severity: 'info',
      code: 'GRV_RULE_RETURN',
      message: 'Explicitly return a boolean (true/false) so rule branch evaluation is unambiguous.',
    })
  }
  for (const rule of HAZARD_RULES) {
    if (rule.pattern.test(script)) {
      diagnostics.push({
        severity: rule.severity,
        code: rule.code,
        message: rule.message,
        line: findLineNumber(script, rule.pattern),
      })
    }
  }
  const detectedInputs = collectMatches(script, [
    /inputMap\.get\(\s*["']([^"']+)["']\s*\)/g,
    /inputMap\[\s*["']([^"']+)["']\s*\]/g,
  ])
  const detectedOutputs = collectMatches(script, [
    /returnMap\.put\(\s*["']([^"']+)["']/g,
    /\breturn\s*\[\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/g,
  ])
  return {
    valid: diagnostics.every((d) => d.severity !== 'error'),
    lineCount,
    detectedInputs,
    detectedOutputs,
    diagnostics,
  }
}

export type GroovyTokenKind = 'comment' | 'string' | 'keyword' | 'jdeGlobal' | 'number' | 'plain'

export interface GroovyToken {
  readonly kind: GroovyTokenKind
  readonly text: string
}

const GROOVY_KEYWORDS = new Set([
  'import',
  'def',
  'return',
  'if',
  'else',
  'for',
  'while',
  'try',
  'catch',
  'finally',
  'new',
  'true',
  'false',
  'null',
  'in',
  'as',
  'instanceof',
  'String',
  'HashMap',
  'Object',
  'BigDecimal',
  'List',
  'Map',
  'Boolean',
  'Integer',
])

const JDE_GLOBALS = new Set([
  'orchAttr',
  'inputMap',
  'returnMap',
  'OrchestrationAttributes',
  'writeDebug',
  'writeWarn',
  'writeError',
])

const TOKEN_RE =
  /(\/\/.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/gm

function classifyWord(word: string): GroovyTokenKind {
  if (JDE_GLOBALS.has(word)) {
    return 'jdeGlobal'
  }
  return GROOVY_KEYWORDS.has(word) ? 'keyword' : 'plain'
}

/** CSP-safe Groovy line tokenizer for syntax-colored rendering. */
export function tokenizeGroovyLine(line: string): readonly GroovyToken[] {
  if (line === '') {
    return [{ kind: 'plain', text: ' ' }]
  }
  const tokens: GroovyToken[] = []
  let lastIndex = 0
  for (const match of line.matchAll(TOKEN_RE)) {
    const start = match.index
    if (start > lastIndex) {
      tokens.push({ kind: 'plain', text: line.slice(lastIndex, start) })
    }
    const text = match[0]
    let kind: GroovyTokenKind = 'plain'
    if (match[1] !== undefined) {
      kind = 'comment'
    } else if (match[2] !== undefined) {
      kind = 'string'
    } else if (match[3] !== undefined) {
      kind = 'number'
    } else if (match[4] !== undefined) {
      kind = classifyWord(text)
    }
    tokens.push({ kind, text })
    lastIndex = start + text.length
  }
  if (lastIndex < line.length) {
    tokens.push({ kind: 'plain', text: line.slice(lastIndex) })
  }
  return tokens
}

// ---------------------------------------------------------------------------
// Local Strict-CSP Simulator for JD Edwards Logic Extensions (`LEX`)
// ---------------------------------------------------------------------------

export interface LogicExtensionTraceEntry {
  readonly statementId: string
  readonly kind: LogicExtensionStatement['kind']
  readonly summary: string
}

export interface LogicExtensionDiagnosticLog {
  readonly level: 'info' | 'warning' | 'error'
  readonly message: string
}

export interface LogicExtensionSimulationResult {
  readonly ok: boolean
  readonly outputs: Readonly<Record<string, unknown>>
  readonly variables: Readonly<Record<string, unknown>>
  readonly trace: readonly LogicExtensionTraceEntry[]
  readonly diagnostics: readonly LogicExtensionDiagnosticLog[]
  readonly touchedTables: readonly {
    readonly table: string
    readonly operation: LogicExtensionTableOp
  }[]
  readonly error?: string | undefined
}

const OFFLINE_LEX_TABLE_SAMPLES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  F03012: {
    AN8: '4242',
    ACL: 50000,
    APRC: 18500,
    CRCD: 'USD',
    HOLD: '',
  },
  F4201: {
    AN8: '4242',
    OTOT: 14850,
    DOCO: 240118,
    HOLD: 'C1',
  },
  F41021: {
    MCU: 'M30',
    ITM: 210,
    LOCN: 'A01',
    LOTN: 'LOT-2601',
    LOTS: '',
    PQOH: 120,
  },
}

function toNum(val: unknown): number {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : 0
  }
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function resolveAtom(raw: string, vars: Readonly<Record<string, unknown>>): unknown {
  const token = raw.trim()
  if (token === '') {
    return ''
  }
  if (
    (token.startsWith('"') && token.endsWith('"')) ||
    (token.startsWith("'") && token.endsWith("'"))
  ) {
    return token.slice(1, -1)
  }
  if (token === 'true') {
    return true
  }
  if (token === 'false') {
    return false
  }
  if (/^-?\d+(?:\.\d+)?$/.test(token)) {
    return Number(token)
  }
  if (Object.hasOwn(vars, token)) {
    return vars[token]
  }
  return token
}

function splitTopLevelBinary(
  expr: string,
  operators: readonly string[],
): { readonly left: string; readonly op: string; readonly right: string } | undefined {
  let depth = 0
  let quote: string | undefined
  for (let i = expr.length - 1; i >= 0; i -= 1) {
    const ch = expr[i]
    if (quote !== undefined) {
      if (ch === quote) {
        quote = undefined
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === ')') {
      depth += 1
      continue
    }
    if (ch === '(') {
      depth -= 1
      continue
    }
    if (depth !== 0) {
      continue
    }
    for (const op of operators) {
      const start = i - op.length + 1
      if (start > 0 && expr.slice(start, i + 1) === op) {
        return {
          left: expr.slice(0, start).trim(),
          op,
          right: expr.slice(i + 1).trim(),
        }
      }
    }
  }
  return undefined
}

function evalExpression(raw: string, vars: Readonly<Record<string, unknown>>): unknown {
  let expr = raw.trim()
  if (expr.startsWith('(') && expr.endsWith(')')) {
    expr = expr.slice(1, -1).trim()
  }
  const addSub = splitTopLevelBinary(expr, ['+', '-'])
  if (addSub) {
    const l = evalExpression(addSub.left, vars)
    const r = evalExpression(addSub.right, vars)
    if (addSub.op === '+' && (typeof l === 'string' || typeof r === 'string')) {
      return `${String(l)}${String(r)}`
    }
    return addSub.op === '+' ? toNum(l) + toNum(r) : toNum(l) - toNum(r)
  }
  const mulDiv = splitTopLevelBinary(expr, ['*', '/'])
  if (mulDiv) {
    const l = toNum(evalExpression(mulDiv.left, vars))
    const r = toNum(evalExpression(mulDiv.right, vars))
    if (mulDiv.op === '/') {
      return r === 0 ? 0 : l / r
    }
    return l * r
  }
  return resolveAtom(expr, vars)
}

function evalCondition(raw: string, vars: Readonly<Record<string, unknown>>): boolean {
  const expr = raw.trim()
  if (expr === '' || expr.toLowerCase() === 'true') {
    return true
  }
  if (expr.toLowerCase() === 'false') {
    return false
  }
  const cmp = splitTopLevelBinary(expr, ['>=', '<=', '!=', '==', '>', '<'])
  if (!cmp) {
    return Boolean(evalExpression(expr, vars))
  }
  const l = evalExpression(cmp.left, vars)
  const r = evalExpression(cmp.right, vars)
  switch (cmp.op) {
    case '==':
      return String(l) === String(r)
    case '!=':
      return String(l) !== String(r)
    case '>':
      return toNum(l) > toNum(r)
    case '<':
      return toNum(l) < toNum(r)
    case '>=':
      return toNum(l) >= toNum(r)
    case '<=':
      return toNum(l) <= toNum(r)
    default:
      return false
  }
}

interface SimContext {
  readonly vars: Record<string, unknown>
  readonly trace: LogicExtensionTraceEntry[]
  readonly diagnostics: LogicExtensionDiagnosticLog[]
  readonly touchedTables: { readonly table: string; readonly operation: LogicExtensionTableOp }[]
  readonly mockTables: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

const MAX_WHILE_ITERATIONS = 50

function executeTableIo(
  stmt: Extract<LogicExtensionStatement, { kind: 'table_io' }>,
  ctx: SimContext,
): void {
  const tableKey = stmt.table.trim().toUpperCase()
  ctx.touchedTables.push({ table: tableKey, operation: stmt.operation })
  const row = ctx.mockTables[tableKey] ?? OFFLINE_LEX_TABLE_SAMPLES[tableKey] ?? {}
  if (
    stmt.operation === 'fetchSingle' ||
    stmt.operation === 'select' ||
    stmt.operation === 'fetchNext'
  ) {
    for (const m of stmt.mappings) {
      const colKey = m.column.includes('.') ? (m.column.split('.').pop() ?? m.column) : m.column
      ctx.vars[m.variable] = Object.hasOwn(row, colKey) ? row[colKey] : 0
    }
  }
  ctx.trace.push({
    statementId: stmt.id,
    kind: stmt.kind,
    summary: `${stmt.operation} ${tableKey} (${stmt.mappings.length} mapping${stmt.mappings.length === 1 ? '' : 's'})`,
  })
}

function executeArrayOp(
  stmt: Extract<LogicExtensionStatement, { kind: 'array_op' }>,
  ctx: SimContext,
): void {
  const current = Array.isArray(ctx.vars[stmt.arrayName])
    ? [...(ctx.vars[stmt.arrayName] as unknown[])]
    : []
  if (stmt.action === 'clear') {
    ctx.vars[stmt.arrayName] = []
  } else if (stmt.action === 'append') {
    current.push(evalExpression(stmt.value, ctx.vars))
    ctx.vars[stmt.arrayName] = current
  } else if (stmt.action === 'length' && stmt.value.trim() !== '') {
    ctx.vars[stmt.value.trim()] = current.length
  }
  ctx.trace.push({
    statementId: stmt.id,
    kind: stmt.kind,
    summary: `Array ${stmt.arrayName}.${stmt.action}(${stmt.value})`,
  })
}

function formatSimValue(value: unknown): string {
  if (value === undefined || value === null) {
    return ''
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return JSON.stringify(value)
}

function executeWhileLoop(
  stmt: Extract<LogicExtensionStatement, { kind: 'while_loop' }>,
  ctx: SimContext,
): void {
  let count = 0
  while (evalCondition(stmt.condition, ctx.vars) && count < MAX_WHILE_ITERATIONS) {
    count += 1
    executeStatements(stmt.bodyStatements, ctx)
  }
  ctx.trace.push({
    statementId: stmt.id,
    kind: stmt.kind,
    summary: `While (${stmt.condition}) ran ${count} iteration(s)`,
  })
}

function executeDiagnostics(
  stmt: Extract<LogicExtensionStatement, { kind: 'diagnostics' }>,
  ctx: SimContext,
): void {
  const msg = stmt.message.replaceAll(/\$\{([^}]+)\}/g, (_m, k: string) =>
    formatSimValue(ctx.vars[k.trim()]),
  )
  ctx.diagnostics.push({ level: stmt.level, message: msg })
  ctx.trace.push({
    statementId: stmt.id,
    kind: stmt.kind,
    summary: `[${stmt.level.toUpperCase()}] ${msg}`,
  })
}

function executeSingleStatement(stmt: LogicExtensionStatement, ctx: SimContext): void {
  switch (stmt.kind) {
    case 'assignment': {
      const val = evalExpression(stmt.expression, ctx.vars)
      ctx.vars[stmt.target] = val
      ctx.trace.push({
        statementId: stmt.id,
        kind: stmt.kind,
        summary: `${stmt.target} = ${formatSimValue(val)}`,
      })
      return
    }
    case 'table_io':
      executeTableIo(stmt, ctx)
      return
    case 'if_else': {
      const branch = evalCondition(stmt.condition, ctx.vars)
      ctx.trace.push({
        statementId: stmt.id,
        kind: stmt.kind,
        summary: `If (${stmt.condition}) → ${branch ? 'THEN' : 'ELSE'}`,
      })
      executeStatements(branch ? stmt.thenStatements : stmt.elseStatements, ctx)
      return
    }
    case 'while_loop':
      executeWhileLoop(stmt, ctx)
      return
    case 'business_function':
      ctx.trace.push({
        statementId: stmt.id,
        kind: stmt.kind,
        summary: `Call ${stmt.bfnName}.${stmt.functionName} (simulated)`,
      })
      return
    case 'array_op':
      executeArrayOp(stmt, ctx)
      return
    case 'diagnostics':
      executeDiagnostics(stmt, ctx)
      return
  }
}

function executeStatements(statements: readonly LogicExtensionStatement[], ctx: SimContext): void {
  for (const stmt of statements) {
    executeSingleStatement(stmt, ctx)
  }
}

/** Runs a strict-CSP local dry-run simulation of a Logic Extension document. */
export function simulateLogicExtension(
  doc: LogicExtensionDoc,
  inputValues: Readonly<Record<string, unknown>> = {},
  mockTables: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {},
): LogicExtensionSimulationResult {
  const vars: Record<string, unknown> = {}
  for (const param of doc.parameters) {
    if (Object.hasOwn(inputValues, param.name)) {
      vars[param.name] = inputValues[param.name]
    } else {
      vars[param.name] = param.dataType.toLowerCase() === 'numeric' ? 0 : ''
    }
  }
  for (const [k, v] of Object.entries(inputValues)) {
    vars[k] = v
  }
  const ctx: SimContext = { vars, trace: [], diagnostics: [], touchedTables: [], mockTables }
  executeStatements(doc.statements, ctx)
  const outputs: Record<string, unknown> = {}
  for (const param of doc.parameters) {
    if (param.ioType === 'out' || param.ioType === 'both') {
      outputs[param.name] = ctx.vars[param.name]
    }
  }
  return {
    ok: ctx.diagnostics.every((d) => d.level !== 'error'),
    outputs,
    variables: { ...ctx.vars },
    trace: ctx.trace,
    diagnostics: ctx.diagnostics,
    touchedTables: ctx.touchedTables,
  }
}

// ---------------------------------------------------------------------------
// 4. D2 Declarative Dragging Candidates for Logic Extension Statement Trees
// ---------------------------------------------------------------------------

export interface LexStatementDragCandidate {
  readonly id: string
  readonly index: number
  readonly label: string
  readonly state: readonly LogicExtensionStatement[]
}

function findLexStmtRecursive(
  list: readonly LogicExtensionStatement[],
  stmtId: string,
): LogicExtensionStatement | undefined {
  for (const s of list) {
    if (s.id === stmtId) {
      return s
    }
    if (s.kind === 'if_else') {
      const found =
        findLexStmtRecursive(s.thenStatements, stmtId) ??
        findLexStmtRecursive(s.elseStatements, stmtId)
      if (found) {
        return found
      }
    } else if (s.kind === 'while_loop') {
      const found = findLexStmtRecursive(s.bodyStatements, stmtId)
      if (found) {
        return found
      }
    }
  }
  return undefined
}

function removeLexStmtRecursive(
  list: readonly LogicExtensionStatement[],
  stmtId: string,
): readonly LogicExtensionStatement[] {
  const out: LogicExtensionStatement[] = []
  for (const s of list) {
    if (s.id === stmtId) {
      continue
    }
    if (s.kind === 'if_else') {
      out.push({
        ...s,
        thenStatements: removeLexStmtRecursive(s.thenStatements, stmtId),
        elseStatements: removeLexStmtRecursive(s.elseStatements, stmtId),
      })
    } else if (s.kind === 'while_loop') {
      out.push({
        ...s,
        bodyStatements: removeLexStmtRecursive(s.bodyStatements, stmtId),
      })
    } else {
      out.push(s)
    }
  }
  return out
}

type LexInsertTarget =
  | { readonly kind: 'root' }
  | { readonly kind: 'branch'; readonly parentId: string; readonly lane: 'then' | 'else' | 'body' }

function spliceLex(
  list: readonly LogicExtensionStatement[],
  stmt: LogicExtensionStatement,
  idx: number,
): readonly LogicExtensionStatement[] {
  return [...list.slice(0, idx), stmt, ...list.slice(idx)]
}

function insertLexStmtAt(
  list: readonly LogicExtensionStatement[],
  stmt: LogicExtensionStatement,
  target: LexInsertTarget,
  idx: number,
): readonly LogicExtensionStatement[] {
  if (target.kind === 'root') {
    return spliceLex(list, stmt, idx)
  }
  return list.map((s) => {
    if (s.kind === 'if_else') {
      if (s.id === target.parentId) {
        return target.lane === 'then'
          ? { ...s, thenStatements: spliceLex(s.thenStatements, stmt, idx) }
          : { ...s, elseStatements: spliceLex(s.elseStatements, stmt, idx) }
      }
      return {
        ...s,
        thenStatements: insertLexStmtAt(s.thenStatements, stmt, target, idx),
        elseStatements: insertLexStmtAt(s.elseStatements, stmt, target, idx),
      }
    }
    if (s.kind === 'while_loop') {
      if (s.id === target.parentId) {
        return { ...s, bodyStatements: spliceLex(s.bodyStatements, stmt, idx) }
      }
      return { ...s, bodyStatements: insertLexStmtAt(s.bodyStatements, stmt, target, idx) }
    }
    return s
  })
}

function lexTreeSignature(list: readonly LogicExtensionStatement[]): string {
  return list
    .map((s) => {
      if (s.kind === 'if_else') {
        return `${s.id}[${lexTreeSignature(s.thenStatements)}|${lexTreeSignature(s.elseStatements)}]`
      }
      if (s.kind === 'while_loop') {
        return `${s.id}[${lexTreeSignature(s.bodyStatements)}]`
      }
      return s.id
    })
    .join(',')
}

function collectLexLanes(
  list: readonly LogicExtensionStatement[],
  out: {
    readonly parentId: string
    readonly lane: 'then' | 'else' | 'body'
    readonly count: number
  }[],
): void {
  for (const s of list) {
    if (s.kind === 'if_else') {
      out.push({ parentId: s.id, lane: 'then', count: s.thenStatements.length })
      out.push({ parentId: s.id, lane: 'else', count: s.elseStatements.length })
      collectLexLanes(s.thenStatements, out)
      collectLexLanes(s.elseStatements, out)
    } else if (s.kind === 'while_loop') {
      out.push({ parentId: s.id, lane: 'body', count: s.bodyStatements.length })
      collectLexLanes(s.bodyStatements, out)
    }
  }
}

/**
 * Generates every valid candidate future Logic Extension statement tree for D2 Declarative
 * Dragging across root and all non-descendant `THEN`, `ELSE`, and `While` swimlanes.
 */
export function buildLexStatementDragCandidates(
  statements: readonly LogicExtensionStatement[],
  draggedId: string,
): readonly LexStatementDragCandidate[] {
  const dragged = findLexStmtRecursive(statements, draggedId)
  if (!dragged) {
    return []
  }
  const originSig = lexTreeSignature(statements)
  const stripped = removeLexStmtRecursive(statements, draggedId)
  const candidates: LexStatementDragCandidate[] = []
  const seen = new Set<string>()
  let seq = 0

  const add = (id: string, target: LexInsertTarget, idx: number, label: string) => {
    const next = insertLexStmtAt(stripped, dragged, target, idx)
    const sig = lexTreeSignature(next)
    if (seen.has(sig)) {
      return
    }
    seen.add(sig)
    candidates.push({ id, index: seq, label, state: sig === originSig ? statements : next })
    seq += 1
  }

  for (let i = 0; i <= stripped.length; i += 1) {
    add(`root:${i}`, { kind: 'root' }, i, `Move to Root position ${i + 1}`)
  }
  const lanes: { parentId: string; lane: 'then' | 'else' | 'body'; count: number }[] = []
  collectLexLanes(stripped, lanes)
  for (const l of lanes) {
    const parent = findLexStmtRecursive(stripped, l.parentId)
    const parentLabel = parent?.label ?? l.parentId
    let laneName = 'Loop body'
    if (l.lane === 'then') {
      laneName = 'Then'
    } else if (l.lane === 'else') {
      laneName = 'Else'
    }
    for (let i = 0; i <= l.count; i += 1) {
      add(
        `${l.parentId}:${l.lane}:${i}`,
        { kind: 'branch', parentId: l.parentId, lane: l.lane },
        i,
        `Move to ${laneName} of ${parentLabel} position ${i + 1}`,
      )
    }
  }
  return candidates
}
