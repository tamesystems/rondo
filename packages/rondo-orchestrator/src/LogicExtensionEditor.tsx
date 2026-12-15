import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import {
  Banner,
  Button,
  color,
  createDomSampler,
  d,
  font,
  Icon,
  requestRender,
  SelectField,
  startDeclarativeDrag,
  StatusBadge,
  TextField,
  TextInput,
  type Candidate,
  type IconName,
  type Tone,
  typeScale,
} from '@tamesystems/rondo-ui'

import {
  countLogicExtensionStatements,
  diffComponentToPatches,
  type LogicExtensionDoc,
  type LogicExtensionFieldMap,
  type LogicExtensionParam,
  type LogicExtensionStatement,
  type LogicExtensionTableOp,
} from './component-codecs.ts'
import {
  buildLexStatementDragCandidates,
  simulateLogicExtension,
  type LogicExtensionSimulationResult,
} from './groovy-lex.ts'
import type { StudioReadClient, StudioTableColumnInfo } from './studio-client.ts'

export interface LogicExtensionEditorProps {
  readonly doc: LogicExtensionDoc
  readonly studioClient: StudioReadClient
  readonly onChange: (next: LogicExtensionDoc) => void
}

const STATEMENT_KIND_META: Readonly<
  Record<
    LogicExtensionStatement['kind'],
    { readonly label: string; readonly tone: Tone; readonly icon: IconName }
  >
> = {
  assignment: { label: 'Assignment', tone: 'info', icon: 'code' },
  table_io: { label: 'Table I/O', tone: 'success', icon: 'list' },
  if_else: { label: 'If / Else', tone: 'warning', icon: 'alert' },
  while_loop: { label: 'While Loop', tone: 'warning', icon: 'rotate' },
  business_function: { label: 'BSFN', tone: 'info', icon: 'send' },
  array_op: { label: 'Array', tone: 'neutral', icon: 'list' },
  diagnostics: { label: 'Diagnostics', tone: 'danger', icon: 'info' },
}

const TABLE_OP_OPTIONS: readonly {
  readonly value: LogicExtensionTableOp
  readonly label: string
}[] = [
  { value: 'fetchSingle', label: 'Fetch Single' },
  { value: 'select', label: 'Select' },
  { value: 'fetchNext', label: 'Fetch Next' },
  { value: 'insert', label: 'Insert' },
  { value: 'update', label: 'Update' },
  { value: 'delete', label: 'Delete' },
]

function createStarterStatement(kind: LogicExtensionStatement['kind']): LogicExtensionStatement {
  const id = `lex_${Date.now().toString(36)}_${Math.floor(Math.random() * 1000)}`
  switch (kind) {
    case 'assignment':
      return { id, kind, target: 'Result', expression: '0', extra: {} }
    case 'table_io':
      return {
        id,
        kind,
        operation: 'fetchSingle',
        table: 'F03012',
        where: [{ column: 'AN8', variable: 'CustomerAN8' }],
        mappings: [{ column: 'ACL', variable: 'CreditLimit' }],
        extra: {},
      }
    case 'if_else':
      return {
        id,
        kind,
        condition: 'AvailableCredit < 0',
        thenStatements: [],
        elseStatements: [],
        extra: {},
      }
    case 'while_loop':
      return { id, kind, condition: 'Counter < 3', bodyStatements: [], extra: {} }
    case 'business_function':
      return {
        id,
        kind,
        bfnName: 'B4200310',
        functionName: 'F4211FSBeginDoc',
        mappings: [],
        extra: {},
      }
    case 'array_op':
      return { id, kind, arrayName: 'Items', action: 'append', value: 'CustomerAN8', extra: {} }
    case 'diagnostics':
      return { id, kind, level: 'info', message: 'Trace: ${AvailableCredit}', extra: {} }
  }
}

function summarizeStatement(stmt: LogicExtensionStatement): string {
  switch (stmt.kind) {
    case 'assignment':
      return `${stmt.target} = ${stmt.expression}`
    case 'table_io': {
      const maps = stmt.mappings.map((m) => `${m.column}→${m.variable}`).join(', ')
      return `${stmt.operation} ${stmt.table}${maps ? ` · ${maps}` : ''}`
    }
    case 'if_else':
      return `if (${stmt.condition})`
    case 'while_loop':
      return `while (${stmt.condition})`
    case 'business_function':
      return `${stmt.bfnName}.${stmt.functionName}()`
    case 'array_op':
      return `${stmt.arrayName}.${stmt.action}(${stmt.value})`
    case 'diagnostics':
      return `[${stmt.level.toUpperCase()}] ${stmt.message}`
  }
}

function updateStmtTree(
  list: readonly LogicExtensionStatement[],
  targetId: string,
  updater: (stmt: LogicExtensionStatement) => LogicExtensionStatement,
): readonly LogicExtensionStatement[] {
  return list.map((stmt) => {
    if (stmt.id === targetId) {
      return updater(stmt)
    }
    if (stmt.kind === 'if_else') {
      return {
        ...stmt,
        thenStatements: updateStmtTree(stmt.thenStatements, targetId, updater),
        elseStatements: updateStmtTree(stmt.elseStatements, targetId, updater),
      }
    }
    if (stmt.kind === 'while_loop') {
      return { ...stmt, bodyStatements: updateStmtTree(stmt.bodyStatements, targetId, updater) }
    }
    return stmt
  })
}

function removeStmtTree(
  list: readonly LogicExtensionStatement[],
  targetId: string,
): readonly LogicExtensionStatement[] {
  const out: LogicExtensionStatement[] = []
  for (const stmt of list) {
    if (stmt.id === targetId) {
      continue
    }
    if (stmt.kind === 'if_else') {
      out.push({
        ...stmt,
        thenStatements: removeStmtTree(stmt.thenStatements, targetId),
        elseStatements: removeStmtTree(stmt.elseStatements, targetId),
      })
    } else if (stmt.kind === 'while_loop') {
      out.push({ ...stmt, bodyStatements: removeStmtTree(stmt.bodyStatements, targetId) })
    } else {
      out.push(stmt)
    }
  }
  return out
}

function moveStmtTree(
  list: readonly LogicExtensionStatement[],
  targetId: string,
  dir: 'up' | 'down',
): readonly LogicExtensionStatement[] {
  const idx = list.findIndex((s) => s.id === targetId)
  if (idx >= 0) {
    const swapIdx = dir === 'up' ? idx - 1 : idx + 1
    if (swapIdx < 0 || swapIdx >= list.length) {
      return list
    }
    const copy = [...list]
    const a = copy[idx]
    const b = copy[swapIdx]
    if (a && b) {
      copy[idx] = b
      copy[swapIdx] = a
    }
    return copy
  }
  return list.map((stmt) => {
    if (stmt.kind === 'if_else') {
      return {
        ...stmt,
        thenStatements: moveStmtTree(stmt.thenStatements, targetId, dir),
        elseStatements: moveStmtTree(stmt.elseStatements, targetId, dir),
      }
    }
    if (stmt.kind === 'while_loop') {
      return { ...stmt, bodyStatements: moveStmtTree(stmt.bodyStatements, targetId, dir) }
    }
    return stmt
  })
}

interface LexEditorLocalState {
  expandedStmtId?: string | undefined
  lookupTable?: string | undefined
  lookupColumns: readonly StudioTableColumnInfo[]
  simInputs: Record<string, string>
  simResult?: LogicExtensionSimulationResult | undefined
  previewStatements?: readonly LogicExtensionStatement[] | undefined
  activeDragId?: string | undefined
  listHostEl?: HTMLElement | undefined
  notice?: { readonly headline: string; readonly detail: string } | undefined
}

function renderFieldMapList(
  label: string,
  items: readonly LogicExtensionFieldMap[],
  onChange: (next: readonly LogicExtensionFieldMap[]) => void,
): RemixNode {
  return (
    <div mix={subList}>
      <div mix={rowBetween}>
        <span mix={metaLabel}>
          {label} ({items.length})
        </span>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => onChange([...items, { column: 'AN8', variable: 'CustomerAN8' }])}
        >
          + Add
        </Button>
      </div>
      {items.map((m, idx) => (
        <div key={idx} mix={mapInlineRow}>
          <TextInput
            ariaLabel={`${label} column ${idx + 1}`}
            size="xs"
            monospace
            value={m.column}
            onChange={(column) =>
              onChange(items.map((row, i) => (i === idx ? { ...row, column } : row)))
            }
          />
          <span mix={metaLabel}>→</span>
          <TextInput
            ariaLabel={`${label} variable ${idx + 1}`}
            size="xs"
            monospace
            value={m.variable}
            onChange={(variable) =>
              onChange(items.map((row, i) => (i === idx ? { ...row, variable } : row)))
            }
          />
          <button
            type="button"
            mix={[miniRemoveBtn, on('click', () => onChange(items.filter((_, i) => i !== idx)))]}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  )
}

function renderTableIoFields(
  stmt: Extract<LogicExtensionStatement, { kind: 'table_io' }>,
  local: LexEditorLocalState,
  onUpdate: (next: LogicExtensionStatement) => void,
  onLookupColumns: (table: string) => void,
): RemixNode {
  return (
    <div mix={editorBody}>
      <div mix={fieldGrid}>
        <SelectField
          id={`lex-op-${stmt.id}`}
          label="Operation"
          value={stmt.operation}
          options={TABLE_OP_OPTIONS}
          onChange={(v) => onUpdate({ ...stmt, operation: v as LogicExtensionTableOp })}
        />
        <TextField
          id={`lex-tbl-${stmt.id}`}
          label="JDE Table (e.g. F03012)"
          value={stmt.table}
          onChange={(table) => onUpdate({ ...stmt, table })}
        />
      </div>
      <div mix={rowBetween}>
        <span mix={metaLabel}>Live Table Schema Assist</span>
        <Button size="sm" variant="secondary" onPress={() => onLookupColumns(stmt.table)}>
          <Icon name="search" size={13} />
          Lookup {stmt.table || 'Table'} Columns
        </Button>
      </div>
      {local.lookupTable === stmt.table && local.lookupColumns.length > 0 ? (
        <div mix={chipRow}>
          {local.lookupColumns.map((col) => (
            <button
              key={col.alias}
              type="button"
              mix={[
                schemaColChip,
                on('click', () =>
                  onUpdate({
                    ...stmt,
                    mappings: [...stmt.mappings, { column: col.alias, variable: col.alias }],
                  }),
                ),
              ]}
            >
              + {col.alias} ({col.title})
            </button>
          ))}
        </div>
      ) : null}
      {renderFieldMapList('WHERE', stmt.where, (where) => onUpdate({ ...stmt, where }))}
      {renderFieldMapList('Column → Variable', stmt.mappings, (mappings) =>
        onUpdate({ ...stmt, mappings }),
      )}
    </div>
  )
}

function renderStatementInlineEditor(
  stmt: LogicExtensionStatement,
  local: LexEditorLocalState,
  onUpdate: (next: LogicExtensionStatement) => void,
  onLookupColumns: (table: string) => void,
): RemixNode {
  switch (stmt.kind) {
    case 'assignment':
      return (
        <div mix={editorBody}>
          <div mix={fieldGrid}>
            <TextField
              id={`lex-tgt-${stmt.id}`}
              label="Target Variable"
              value={stmt.target}
              onChange={(target) => onUpdate({ ...stmt, target })}
            />
            <TextField
              id={`lex-expr-${stmt.id}`}
              label="Expression"
              value={stmt.expression}
              onChange={(expression) => onUpdate({ ...stmt, expression })}
            />
          </div>
        </div>
      )
    case 'table_io':
      return renderTableIoFields(stmt, local, onUpdate, onLookupColumns)
    case 'if_else':
    case 'while_loop':
      return (
        <div mix={editorBody}>
          <TextField
            id={`lex-cond-${stmt.id}`}
            label="Condition Expression"
            value={stmt.condition}
            onChange={(condition) => onUpdate({ ...stmt, condition })}
          />
        </div>
      )
    case 'business_function':
      return (
        <div mix={editorBody}>
          <div mix={fieldGrid}>
            <TextField
              id={`lex-bfn-${stmt.id}`}
              label="BSFN Object (e.g. B4200310)"
              value={stmt.bfnName}
              onChange={(bfnName) => onUpdate({ ...stmt, bfnName })}
            />
            <TextField
              id={`lex-fn-${stmt.id}`}
              label="Function Name"
              value={stmt.functionName}
              onChange={(functionName) => onUpdate({ ...stmt, functionName })}
            />
          </div>
        </div>
      )
    case 'array_op':
      return (
        <div mix={editorBody}>
          <div mix={fieldGrid}>
            <TextField
              id={`lex-arr-${stmt.id}`}
              label="Array Name"
              value={stmt.arrayName}
              onChange={(arrayName) => onUpdate({ ...stmt, arrayName })}
            />
            <SelectField
              id={`lex-act-${stmt.id}`}
              label="Action"
              value={stmt.action}
              options={[
                { value: 'append', label: 'Append Item' },
                { value: 'length', label: 'Store Length' },
                { value: 'clear', label: 'Clear Array' },
              ]}
              onChange={(v) =>
                onUpdate({
                  ...stmt,
                  action: v === 'clear' || v === 'length' ? v : 'append',
                })
              }
            />
            <TextField
              id={`lex-val-${stmt.id}`}
              label="Value / Target"
              value={stmt.value}
              onChange={(value) => onUpdate({ ...stmt, value })}
            />
          </div>
        </div>
      )
    case 'diagnostics':
      return (
        <div mix={editorBody}>
          <div mix={fieldGrid}>
            <SelectField
              id={`lex-lvl-${stmt.id}`}
              label="Severity"
              value={stmt.level}
              options={[
                { value: 'info', label: 'Info' },
                { value: 'warning', label: 'Warning' },
                { value: 'error', label: 'Error' },
              ]}
              onChange={(v) =>
                onUpdate({
                  ...stmt,
                  level: v === 'error' || v === 'warning' ? v : 'info',
                })
              }
            />
            <TextField
              id={`lex-msg-${stmt.id}`}
              label="Message (supports ${Var})"
              value={stmt.message}
              onChange={(message) => onUpdate({ ...stmt, message })}
            />
          </div>
        </div>
      )
  }
}

interface StatementListContext {
  readonly local: LexEditorLocalState
  readonly onToggleExpand: (id: string) => void
  readonly onUpdate: (id: string, next: LogicExtensionStatement) => void
  readonly onMove: (id: string, dir: 'up' | 'down') => void
  readonly onDelete: (id: string) => void
  readonly onLookupColumns: (table: string) => void
  readonly onBeginDrag?:
    | ((stmtId: string, event: PointerEvent, sourceEl: HTMLElement) => void)
    | undefined
}

function renderNestedChildren(stmt: LogicExtensionStatement, ctx: StatementListContext): RemixNode {
  if (stmt.kind === 'if_else') {
    return (
      <div mix={nestedGrid}>
        <div mix={thenLane}>
          <div mix={rowBetween}>
            <span mix={thenLabel}>THEN ({stmt.thenStatements.length})</span>
            <button
              type="button"
              mix={[
                miniAddBtn,
                on('click', () =>
                  ctx.onUpdate(stmt.id, {
                    ...stmt,
                    thenStatements: [...stmt.thenStatements, createStarterStatement('assignment')],
                  }),
                ),
              ]}
            >
              + Statement
            </button>
          </div>
          {renderStatementList(stmt.thenStatements, ctx)}
        </div>
        <div mix={elseLane}>
          <div mix={rowBetween}>
            <span mix={elseLabel}>ELSE ({stmt.elseStatements.length})</span>
            <button
              type="button"
              mix={[
                miniAddBtn,
                on('click', () =>
                  ctx.onUpdate(stmt.id, {
                    ...stmt,
                    elseStatements: [...stmt.elseStatements, createStarterStatement('assignment')],
                  }),
                ),
              ]}
            >
              + Statement
            </button>
          </div>
          {renderStatementList(stmt.elseStatements, ctx)}
        </div>
      </div>
    )
  }
  if (stmt.kind === 'while_loop') {
    return (
      <div mix={loopLane}>
        <div mix={rowBetween}>
          <span mix={metaLabel}>LOOP BODY ({stmt.bodyStatements.length})</span>
          <button
            type="button"
            mix={[
              miniAddBtn,
              on('click', () =>
                ctx.onUpdate(stmt.id, {
                  ...stmt,
                  bodyStatements: [...stmt.bodyStatements, createStarterStatement('assignment')],
                }),
              ),
            ]}
          >
            + Statement
          </button>
        </div>
        {renderStatementList(stmt.bodyStatements, ctx)}
      </div>
    )
  }
  return null
}

function renderStatementList(
  statements: readonly LogicExtensionStatement[],
  ctx: StatementListContext,
): RemixNode {
  if (statements.length === 0) {
    return <div mix={emptyNote}>No statements in this block.</div>
  }
  return (
    <div mix={stmtList}>
      {statements.map((stmt, idx) => {
        const meta = STATEMENT_KIND_META[stmt.kind]
        const isOpen = ctx.local.expandedStmtId === stmt.id
        const isDragging = ctx.local.activeDragId === stmt.id
        return (
          <div
            key={stmt.id}
            data-drag-id={stmt.id}
            data-dragging={isDragging ? 'true' : undefined}
            mix={[
              stmtCard,
              ...(isOpen ? [stmtCardOpen] : []),
              ...(isDragging ? [stmtCardDragging] : []),
            ]}
          >
            <div mix={stmtHeaderRow}>
              <span
                title="Drag to reorder across root, THEN/ELSE, or While blocks"
                aria-hidden="true"
                mix={[
                  dragGrip,
                  on('pointerdown', (ev) => {
                    const cardEl = ev.currentTarget.closest<HTMLElement>('[data-drag-id]')
                    if (cardEl && ctx.onBeginDrag) {
                      ctx.onBeginDrag(stmt.id, ev, cardEl)
                    }
                  }),
                ]}
              >
                ⋮⋮
              </span>
              <button
                type="button"
                aria-expanded={isOpen}
                mix={[stmtSummaryBtn, on('click', () => ctx.onToggleExpand(stmt.id))]}
              >
                <StatusBadge tone={meta.tone} icon={meta.icon} label={meta.label} />
                <span mix={stmtSummaryText}>{stmt.label ?? summarizeStatement(stmt)}</span>
                {stmt.label ? <code mix={monoSub}>{summarizeStatement(stmt)}</code> : null}
              </button>
              <div mix={stmtActions}>
                <button
                  type="button"
                  disabled={idx === 0}
                  aria-label="Move statement up"
                  mix={[miniIconBtn, on('click', () => ctx.onMove(stmt.id, 'up'))]}
                >
                  ↑
                </button>
                <button
                  type="button"
                  disabled={idx >= statements.length - 1}
                  aria-label="Move statement down"
                  mix={[miniIconBtn, on('click', () => ctx.onMove(stmt.id, 'down'))]}
                >
                  ↓
                </button>
                <button
                  type="button"
                  aria-label="Remove statement"
                  mix={[miniRemoveBtn, on('click', () => ctx.onDelete(stmt.id))]}
                >
                  ×
                </button>
              </div>
            </div>
            {isOpen
              ? renderStatementInlineEditor(
                  stmt,
                  ctx.local,
                  (next) => ctx.onUpdate(stmt.id, next),
                  ctx.onLookupColumns,
                )
              : null}
            {renderNestedChildren(stmt, ctx)}
          </div>
        )
      })}
    </div>
  )
}

function renderParametersCard(
  doc: LogicExtensionDoc,
  onChange: (next: LogicExtensionDoc) => void,
): RemixNode {
  return (
    <div mix={cardBox}>
      <div mix={rowBetween}>
        <div mix={cardTitle}>Data Structure Parameters ({doc.parameters.length})</div>
        <Button
          size="sm"
          variant="secondary"
          onPress={() =>
            onChange({
              ...doc,
              parameters: [
                ...doc.parameters,
                {
                  name: `Param${doc.parameters.length + 1}`,
                  dataType: 'String',
                  ioType: 'in',
                  extra: {},
                },
              ],
            })
          }
        >
          + Add Parameter
        </Button>
      </div>
      <div mix={paramGrid}>
        {doc.parameters.map((param, idx) => (
          <div key={`${param.name}-${idx}`} mix={paramRow}>
            <code mix={monoChip}>{param.name}</code>
            <span mix={metaLabel}>{param.dataType}</span>
            <button
              type="button"
              title="Click to cycle IN / OUT / BOTH"
              mix={[
                ioBadgeBtn,
                on('click', () => {
                  const nextIo = nextParamIoType(param.ioType)
                  onChange({
                    ...doc,
                    parameters: doc.parameters.map((p, i) =>
                      i === idx ? { ...p, ioType: nextIo } : p,
                    ),
                  })
                }),
              ]}
            >
              {param.ioType.toUpperCase()}
            </button>
            <button
              type="button"
              aria-label={`Remove ${param.name}`}
              mix={[
                miniRemoveBtn,
                on('click', () =>
                  onChange({ ...doc, parameters: doc.parameters.filter((_, i) => i !== idx) }),
                ),
              ]}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}

function nextParamIoType(ioType: LogicExtensionParam['ioType']): LogicExtensionParam['ioType'] {
  if (ioType === 'in') {
    return 'out'
  }
  if (ioType === 'out') {
    return 'both'
  }
  return 'in'
}

function diagToneForLevel(level: 'info' | 'warning' | 'error'): 'info' | 'warning' | 'danger' {
  if (level === 'error') {
    return 'danger'
  }
  if (level === 'warning') {
    return 'warning'
  }
  return 'info'
}

function renderSimulatorCard(
  doc: LogicExtensionDoc,
  local: LexEditorLocalState,
  onRunSim: () => void,
  onRender: () => void,
): RemixNode {
  const inputParams = doc.parameters.filter((p) => p.ioType === 'in' || p.ioType === 'both')
  return (
    <div mix={cardBox}>
      <div mix={rowBetween}>
        <div mix={chipGroup}>
          <div mix={cardTitle}>Local Logic Extension Simulator</div>
          {local.simResult ? (
            <StatusBadge
              tone={local.simResult.ok ? 'success' : 'danger'}
              icon={local.simResult.ok ? 'checkCircle' : 'xCircle'}
              label={
                local.simResult.ok
                  ? `Ran ${local.simResult.trace.length} step(s)`
                  : 'Error Diagnostic'
              }
            />
          ) : null}
        </div>
        <Button size="sm" variant="primary" onPress={onRunSim}>
          <Icon name="play" size={13} />
          Simulate Locally
        </Button>
      </div>
      {inputParams.length > 0 ? (
        <div mix={simInputRow}>
          {inputParams.slice(0, 4).map((p) => (
            <label key={p.name} mix={simInputChip}>
              <span mix={metaLabel}>
                {p.name} ({p.dataType})
              </span>
              <TextInput
                size="xs"
                monospace
                value={local.simInputs[p.name] ?? (p.name === 'CustomerAN8' ? '4242' : '')}
                onChange={(nextVal) => {
                  local.simInputs[p.name] = nextVal
                  onRender()
                }}
              />
            </label>
          ))}
        </div>
      ) : null}
      {local.simResult ? (
        <div mix={simResultBox}>
          <div mix={chipRow}>
            {Object.entries(local.simResult.outputs).map(([k, v]) => (
              <div key={k} mix={outputBadge}>
                <code mix={monoChip}>{k}</code>
                <span mix={metaLabel}>=</span>
                <strong>{String(v)}</strong>
              </div>
            ))}
          </div>
          {local.simResult.diagnostics.map((d, i) => (
            <div key={i} mix={diagLine}>
              <StatusBadge
                tone={diagToneForLevel(d.level)}
                icon={d.level === 'error' ? 'xCircle' : 'alert'}
                label={d.level}
              />
              <span>{d.message}</span>
            </div>
          ))}
          <div mix={traceCol}>
            {local.simResult.trace.map((t, i) => (
              <div key={`${t.statementId}-${i}`} mix={traceItem}>
                <span mix={metaLabel}>#{i + 1}</span>
                <span>{t.summary}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** Visual JD Edwards Logic Extension builder with Table I/O schema assist & local dry-run simulator. */
function moveRefusalReason(error: unknown): string | undefined {
  if (!(error instanceof Error) || error.name !== 'LogicExtensionMoveRefusal') {
    return undefined
  }
  const reason = (error as { readonly reason?: unknown }).reason
  return typeof reason === 'string' && reason.trim() !== '' ? reason : undefined
}

function renderMoveNotice(
  notice: { readonly headline: string; readonly detail: string } | undefined,
  onDismiss: () => void,
): RemixNode {
  if (!notice) {
    return null
  }
  return (
    <Banner
      tone="warning"
      headline={notice.headline}
      guidance={notice.detail}
      action={
        <Button size="sm" variant="ghost" onPress={onDismiss}>
          Dismiss
        </Button>
      }
    />
  )
}

function beginLexStatementDrag(options: {
  readonly local: LexEditorLocalState
  readonly statements: readonly LogicExtensionStatement[]
  readonly stmtId: string
  readonly event: PointerEvent
  readonly sourceEl: HTMLElement
  readonly ownerSignal: AbortSignal
  readonly buildContext: (interactive: boolean) => StatementListContext
  readonly commitStatements: (statements: readonly LogicExtensionStatement[]) => void
  readonly onRender: () => void
}): void {
  const { local, statements, stmtId, event, sourceEl, ownerSignal } = options
  const hostEl = local.listHostEl
  if (!hostEl) {
    return
  }
  const builtCandidates = buildLexStatementDragCandidates(statements, stmtId)
  if (builtCandidates.length <= 1) {
    return
  }
  const candidates: readonly Candidate<
    { readonly id: string },
    readonly LogicExtensionStatement[]
  >[] = builtCandidates.map((candidate) => ({
    id: candidate.id,
    label: candidate.id,
    move: candidate.state === statements ? null : { id: candidate.id },
    state: () => candidate.state,
  }))
  startDeclarativeDrag({
    event,
    sourceEl,
    hostEl,
    dragKey: stmtId,
    signal: ownerSignal,
    sampler: createDomSampler<{ readonly id: string }, readonly LogicExtensionStatement[]>({
      hostEl,
      dragKey: stmtId,
      renderCandidate: (candStmts) => renderStatementList(candStmts, options.buildContext(false)),
    }),
    dragSpec: d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin'),
    onPreview: (nextStmts, activeId) => {
      local.previewStatements = nextStmts
      local.activeDragId = activeId
      options.onRender()
    },
    onCommit: (finalStmts) => {
      local.previewStatements = undefined
      local.activeDragId = undefined
      if (finalStmts !== statements) {
        options.commitStatements(finalStmts)
      }
      options.onRender()
    },
    onCancel: () => {
      local.previewStatements = undefined
      local.activeDragId = undefined
      options.onRender()
    },
  })
}

export function LogicExtensionEditor(handle: Handle<LogicExtensionEditorProps>) {
  const local: LexEditorLocalState = {
    lookupColumns: [],
    simInputs: { CustomerAN8: '4242' },
    notice: undefined,
  }
  const onRender = () => requestRender(handle)

  return () => {
    const { doc, studioClient, onChange } = handle.props
    const displayedStatements = local.previewStatements ?? doc.statements
    const commitStatements = (statements: readonly LogicExtensionStatement[]) => {
      const next: LogicExtensionDoc = {
        ...doc,
        statements,
        statementCount: countLogicExtensionStatements(statements),
      }
      try {
        diffComponentToPatches(next)
        local.notice = undefined
        onChange(next)
      } catch (error) {
        const reason = moveRefusalReason(error)
        if (reason === undefined) {
          throw error
        }
        local.notice = { headline: 'Move not applied', detail: reason }
        onRender()
      }
    }
    const buildCtx = (interactive: boolean): StatementListContext => ({
      local,
      onToggleExpand: (id) => {
        local.expandedStmtId = local.expandedStmtId === id ? undefined : id
        onRender()
      },
      onUpdate: (id, next) => commitStatements(updateStmtTree(doc.statements, id, () => next)),
      onMove: (id, dir) => commitStatements(moveStmtTree(doc.statements, id, dir)),
      onDelete: (id) => commitStatements(removeStmtTree(doc.statements, id)),
      onLookupColumns: (table) => {
        if (!table.trim()) {
          return
        }
        void studioClient.getTableOrViewSchema(table).then((cols) => {
          local.lookupTable = table
          local.lookupColumns = cols
          onRender()
        })
      },
      onBeginDrag: interactive
        ? (stmtId, event, sourceEl) =>
            beginLexStatementDrag({
              local,
              statements: doc.statements,
              stmtId,
              event,
              sourceEl,
              ownerSignal: handle.signal,
              buildContext: buildCtx,
              commitStatements,
              onRender,
            })
        : undefined,
    })
    const stmtCtx = buildCtx(true)

    return (
      <div mix={rootCol}>
        {renderMoveNotice(local.notice, () => {
          local.notice = undefined
          onRender()
        })}
        {renderParametersCard(doc, onChange)}

        <div mix={cardBox}>
          <div mix={rowBetween}>
            <div mix={cardTitle}>Logic Statements ({doc.statementCount})</div>
            <div mix={chipRow}>
              {(
                [
                  ['assignment', '+ Assignment'],
                  ['table_io', '+ Table I/O'],
                  ['if_else', '+ If / Else'],
                  ['while_loop', '+ While'],
                  ['business_function', '+ BSFN'],
                  ['array_op', '+ Array'],
                  ['diagnostics', '+ Diagnostics'],
                ] as const
              ).map(([kind, label]) => (
                <Button
                  key={kind}
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    const next = createStarterStatement(kind)
                    commitStatements([...doc.statements, next])
                    local.expandedStmtId = next.id
                    onRender()
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
          <div
            mix={ref((node: HTMLDivElement) => {
              local.listHostEl = node
            })}
          >
            {renderStatementList(displayedStatements, stmtCtx)}
          </div>
        </div>

        {renderSimulatorCard(
          doc,
          local,
          () => {
            local.simResult = simulateLogicExtension(doc, local.simInputs)
            onRender()
          },
          onRender,
        )}
      </div>
    )
  }
}

const rootCol = css({ display: 'grid', gap: '10px', minWidth: 0 })
const cardBox = css({
  display: 'grid',
  gap: '9px',
  padding: '12px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const cardTitle = css({ fontSize: typeScale.sm, fontWeight: 700, color: color.text })
const metaLabel = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.textSecondary })
const rowBetween = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const chipGroup = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' })
const chipRow = css({ display: 'flex', flexWrap: 'wrap', gap: '5px' })
const paramGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
  gap: '6px',
})
const paramRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  padding: '5px 8px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const ioBadgeBtn = css({
  appearance: 'none',
  padding: '1px 6px',
  borderRadius: '999px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brand,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  cursor: 'pointer',
  fontFamily: 'inherit',
})
const stmtList = css({ display: 'grid', gap: '6px' })
const stmtCard = css({
  display: 'grid',
  gap: '6px',
  padding: '8px 10px',
  borderRadius: '7px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const stmtCardOpen = css({
  borderColor: color.brand,
  background: color.surface,
})
const stmtCardDragging = css({
  opacity: 0.25,
  borderStyle: 'dashed',
  borderColor: color.brand,
})
const dragGrip = css({
  display: 'inline-flex',
  alignItems: 'center',
  padding: '0 2px',
  color: color.textSecondary,
  fontSize: typeScale.xs,
  letterSpacing: '-1px',
  cursor: 'grab',
  userSelect: 'none',
  '&:hover': { color: color.brand },
})
const stmtHeaderRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const stmtSummaryBtn = css({
  appearance: 'none',
  flex: 1,
  minWidth: 0,
  border: 'none',
  background: 'transparent',
  padding: 0,
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '7px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  textAlign: 'left',
})
const stmtSummaryText = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const monoSub = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.textSecondary,
})
const stmtActions = css({ display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0 })
const miniIconBtn = css({
  appearance: 'none',
  padding: '2px 6px',
  borderRadius: '4px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  cursor: 'pointer',
  '&:disabled': { opacity: 0.4, cursor: 'default' },
  '&:hover:not(:disabled)': { borderColor: color.brand, color: color.brand },
})
const miniRemoveBtn = css({
  appearance: 'none',
  padding: '2px 6px',
  borderRadius: '4px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.danger,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  cursor: 'pointer',
  '&:hover': { borderColor: color.danger, background: color.dangerRow },
})
const miniAddBtn = css({
  appearance: 'none',
  padding: '2px 7px',
  borderRadius: '4px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.brand,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { borderColor: color.brand, background: color.brandTint },
})
const editorBody = css({
  display: 'grid',
  gap: '8px',
  paddingTop: '8px',
  borderTop: `1px solid ${color.border}`,
})
const fieldGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
  gap: '8px',
})
const subList = css({ display: 'grid', gap: '5px' })
const mapInlineRow = css({ display: 'flex', alignItems: 'center', gap: '6px' })
const schemaColChip = css({
  appearance: 'none',
  padding: '3px 7px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.text,
  fontSize: typeScale.xxs,
  fontFamily: font.mono,
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand, color: color.brand, background: color.brandTint },
})
const nestedGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: '8px',
  paddingTop: '4px',
  '@media (max-width: 720px)': { gridTemplateColumns: '1fr' },
})
const thenLane = css({
  display: 'grid',
  gap: '6px',
  padding: '8px',
  borderRadius: '6px',
  border: `1px solid ${color.success}`,
  background: color.surface,
  alignContent: 'start',
})
const elseLane = css({
  display: 'grid',
  gap: '6px',
  padding: '8px',
  borderRadius: '6px',
  border: `1px solid ${color.warning}`,
  background: color.surface,
  alignContent: 'start',
})
const loopLane = css({
  display: 'grid',
  gap: '6px',
  padding: '8px',
  borderRadius: '6px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
})
const thenLabel = css({ fontSize: typeScale.xxs, fontWeight: 700, color: color.success })
const elseLabel = css({ fontSize: typeScale.xxs, fontWeight: 700, color: color.warning })
const emptyNote = css({ fontSize: typeScale.xs, color: color.textSecondary, fontStyle: 'italic' })
const monoChip = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 5px',
  borderRadius: '4px',
  background: color.page,
  color: color.text,
})
const simInputRow = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
  gap: '6px',
})
const simInputChip = css({
  display: 'grid',
  gap: '3px',
  padding: '5px 8px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const simResultBox = css({
  display: 'grid',
  gap: '8px',
  padding: '10px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const outputBadge = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  padding: '4px 8px',
  borderRadius: '6px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  fontSize: typeScale.xs,
  color: color.text,
})
const diagLine = css({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  fontSize: typeScale.xs,
  color: color.text,
})
const traceCol = css({
  display: 'grid',
  gap: '3px',
  paddingTop: '4px',
  borderTop: `1px solid ${color.border}`,
})
const traceItem = css({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  fontSize: typeScale.xs,
  fontFamily: font.mono,
  color: color.text,
})
