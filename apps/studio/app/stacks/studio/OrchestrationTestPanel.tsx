import { css, on, type Handle } from 'remix/component'

import {
  fetchJargonLabels,
  SERVICE_VERSION_2,
  toInputs,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import {
  AIS_DATA_SERVICE,
  applyJargonLabelsToColumns,
  buildDataServicePayload,
  buildFactsBlockFromDetected,
  detectReplyShape,
  humanizeColumnKey,
  toDetectedTableColumns,
  type DetectedColumn,
  type DetectedReplyShape,
  type OrchestrationBinding,
  type StackAction,
  type StackBlock,
  type StackPatch,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  color,
  font,
  Icon,
  muted,
  requestRender,
  SelectField,
  TextAreaField,
  TextField,
  typeScale,
} from '@tamesystems/rondo-ui'

export { detectReplyShape, humanizeColumnKey, type DetectedColumn, type DetectedReplyShape }

interface TableTarget {
  readonly cardId: string
  readonly tableId: string
  readonly label: string
}

function collectTablesOnCard(
  blocks: readonly StackBlock[],
  cardId: string,
  out: TableTarget[],
): void {
  for (const block of blocks) {
    if (block.kind === 'table') {
      out.push({ cardId, tableId: block.id, label: block.title })
    } else if (block.kind === 'section') {
      collectTablesOnCard(block.blocks, cardId, out)
    } else if (block.kind === 'split') {
      collectTablesOnCard(block.left, cardId, out)
      collectTablesOnCard(block.right, cardId, out)
    }
  }
}

export interface OrchestrationTestPanelProps {
  readonly bindingKey: string
  readonly binding: OrchestrationBinding
  readonly activeCardId: string
  readonly spec: StackSpec
  readonly enterpriseOne?: EnterpriseOne | undefined
  readonly onPatch: (patch: StackPatch) => void
  readonly onPreviewData?: ((entries: Readonly<Record<string, unknown>>) => void) | undefined
}

interface SuggestedTestInput {
  readonly name: string
  readonly defaultValue: string
}

function defaultTextForExpr(spec: StackSpec, expr: unknown): string {
  if (typeof expr === 'string' || typeof expr === 'number' || typeof expr === 'boolean') {
    return String(expr)
  }
  if (typeof expr === 'object' && expr !== null && '$state' in expr) {
    const raw = spec.initialState[(expr as { readonly $state: string }).$state]
    if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
      return String(raw)
    }
  }
  return ''
}

function collectActionCalls(
  actions: readonly StackAction[] | undefined,
  bindingKey: string,
  out: Extract<StackAction, { type: 'callOrchestration' }>[],
): void {
  for (const step of actions ?? []) {
    if (step.type === 'callOrchestration') {
      if (step.binding === bindingKey) {
        out.push(step)
      }
      collectActionCalls(step.onSuccess, bindingKey, out)
    }
  }
}

function collectBindingCalls(
  spec: StackSpec,
  bindingKey: string,
): Extract<StackAction, { type: 'callOrchestration' }>[] {
  const calls: Extract<StackAction, { type: 'callOrchestration' }>[] = []
  const visit = (blocks: readonly StackBlock[]) => {
    for (const block of blocks) {
      if (block.kind === 'form') {
        for (const btn of block.actions) {
          collectActionCalls(btn.actions, bindingKey, calls)
        }
      } else if (block.kind === 'actions') {
        for (const btn of block.buttons) {
          collectActionCalls(btn.actions, bindingKey, calls)
        }
      } else if (block.kind === 'section') {
        visit(block.blocks)
      } else if (block.kind === 'split') {
        visit(block.left)
        visit(block.right)
      }
    }
  }
  for (const card of spec.cards) {
    collectActionCalls(card.onEnter, bindingKey, calls)
    visit(card.blocks)
  }
  return calls
}

function addDataServiceConditionInputs(
  binding: OrchestrationBinding,
  byName: Map<string, string>,
): void {
  for (const cond of binding.dataService?.queryConditions ?? []) {
    const inputName = cond.valueInput.trim()
    if (inputName !== '') {
      byName.set(inputName, cond.defaultValue ?? '')
    }
  }
}

function collectSuggestedTestInputs(
  spec: StackSpec,
  bindingKey: string,
  binding: OrchestrationBinding,
): SuggestedTestInput[] {
  const byName = new Map<string, string>()
  addDataServiceConditionInputs(binding, byName)
  for (const inp of binding.declaredInputs ?? []) {
    if (!byName.has(inp.name)) {
      byName.set(inp.name, '')
    }
  }
  for (const call of collectBindingCalls(spec, bindingKey)) {
    for (const [name, expr] of Object.entries(call.inputs)) {
      const def = defaultTextForExpr(spec, expr)
      if (!byName.has(name) || byName.get(name) === '') {
        byName.set(name, def)
      }
    }
  }
  return [...byName.entries()].map(([name, defaultValue]) => ({ name, defaultValue }))
}

function buildPreviewEntries(
  spec: StackSpec,
  bindingKey: string,
  sampleRows: readonly Readonly<Record<string, unknown>>[],
): Record<string, unknown> {
  const entries: Record<string, unknown> = { [`${bindingKey}Result`]: sampleRows }
  const targetKeys = new Set<string>([`${bindingKey}Result`])
  for (const call of collectBindingCalls(spec, bindingKey)) {
    if (call.targetStateKey) {
      entries[call.targetStateKey] = sampleRows
      targetKeys.add(call.targetStateKey)
    }
  }
  const firstRow = sampleRows[0]
  if (firstRow !== undefined) {
    const visit = (blocks: readonly StackBlock[]) => {
      for (const block of blocks) {
        if (block.kind === 'table' && targetKeys.has(block.rowsPath) && block.selectStateKey) {
          entries[block.selectStateKey] = firstRow
        } else if (block.kind === 'section') {
          visit(block.blocks)
        } else if (block.kind === 'split') {
          visit(block.left)
          visit(block.right)
        }
      }
    }
    for (const card of spec.cards) {
      visit(card.blocks)
    }
  }
  return entries
}

const JDE_AUDIT_KEY = /(?:^|_)(?:USER|PID|JOBN|UPMJ|TDAY|UPMT|URCD|URDT|URAT|URAB|URRF)$/i

function defaultSelectedColumnKeys(columns: readonly DetectedColumn[]): Set<string> {
  const business = columns.filter((col) => !JDE_AUDIT_KEY.test(col.key)).map((col) => col.key)
  return new Set(business.length > 0 ? business : columns.map((col) => col.key))
}

interface DetectedResultsProps {
  readonly detected: DetectedReplyShape
  readonly selectedKeys: ReadonlySet<string>
  readonly bindingKey: string
  readonly binding: OrchestrationBinding
  readonly tables: readonly TableTarget[]
  readonly targetTable: TableTarget | undefined
  readonly addedMessage: string | undefined
  readonly onToggleColumn: (key: string) => void
  readonly onSelectAllColumns: () => void
  readonly onClearColumns: () => void
  readonly onSelectTable: (tableId: string) => void
  readonly onApplyColumns: () => void
  readonly onCreateFacts: () => void
  readonly onPatch: (patch: StackPatch) => void
}

function renderDetectedPathRow(
  detectedPath: string | undefined,
  bindingKey: string,
  binding: OrchestrationBinding,
  onPatch: (patch: StackPatch) => void,
) {
  if (!detectedPath) {
    return null
  }
  const needsUpdate = detectedPath !== (binding.resultPath ?? '')
  return (
    <div mix={pathRow}>
      <code mix={pathCode}>{detectedPath}</code>
      {needsUpdate ? (
        <Button
          size="sm"
          variant="ghost"
          onPress={() =>
            onPatch({
              op: 'setOrchestration',
              key: bindingKey,
              binding: { ...binding, resultPath: detectedPath },
            })
          }
        >
          Use reply path
        </Button>
      ) : (
        <span mix={matchedTag}>Path matched</span>
      )}
    </div>
  )
}

function renderDetectedResults(props: DetectedResultsProps) {
  const { detected, selectedKeys, bindingKey, binding, tables, targetTable } = props
  const rowWord = detected.rowCount === 1 ? 'row' : 'rows'
  const colWord = detected.columns.length === 1 ? 'column' : 'columns'
  const pickedCount = detected.columns.filter((col) => selectedKeys.has(col.key)).length
  const pickedNoun = pickedCount === 1 ? 'column' : 'columns'
  return (
    <div mix={resultsBox}>
      <div mix={summaryRow}>
        <p mix={summaryLine}>
          Found <strong>{detected.rowCount}</strong> {rowWord} ·{' '}
          <strong>{detected.columns.length}</strong> {colWord}
        </p>
        {detected.columns.length > 1 ? (
          <div mix={selectLinks}>
            <button type="button" mix={[tinyLinkBtn, on('click', props.onSelectAllColumns)]}>
              All
            </button>
            <button type="button" mix={[tinyLinkBtn, on('click', props.onClearColumns)]}>
              None
            </button>
          </div>
        ) : null}
      </div>
      {renderDetectedPathRow(detected.resultPath, bindingKey, binding, props.onPatch)}
      {detected.columns.length > 0 ? (
        <>
          <div mix={chipList} role="group" aria-label="Detected columns to include">
            {detected.columns.map((col) => {
              const checked = selectedKeys.has(col.key)
              return (
                <button
                  key={col.key}
                  type="button"
                  aria-pressed={checked}
                  title={`${col.key} (${col.format}): ${col.sample}`}
                  mix={[
                    colChip,
                    checked ? colChipActive : colChipOff,
                    on('click', () => props.onToggleColumn(col.key)),
                  ]}
                >
                  <Icon
                    name={checked ? 'check' : 'plus'}
                    size={11}
                    color={checked ? color.brand : color.textSecondary}
                  />
                  <span mix={colChipLabel}>{col.label}</span>
                  <code mix={colChipKey}>{col.key}</code>
                  {col.format !== 'text' ? <span mix={fmtTag}>{col.format}</span> : null}
                </button>
              )
            })}
          </div>
          {tables.length > 1 ? (
            <SelectField
              id="insp-orch-target-table"
              label="Target table"
              value={targetTable?.tableId ?? ''}
              options={tables.map((t) => ({ value: t.tableId, label: t.label }))}
              onChange={props.onSelectTable}
            />
          ) : null}
          <div mix={applyBtns}>
            <Button
              size="sm"
              variant="secondary"
              disabled={pickedCount === 0}
              onPress={props.onApplyColumns}
            >
              {targetTable !== undefined
                ? `Add ${pickedCount} ${pickedNoun} to ${targetTable.label}`
                : `Create table (${pickedCount} ${pickedNoun})`}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={pickedCount === 0}
              onPress={props.onCreateFacts}
            >
              Create facts summary
            </Button>
          </div>
        </>
      ) : null}
      {props.addedMessage ? <p mix={savedNote}>{props.addedMessage}</p> : null}
    </div>
  )
}

function renderSamplePasteBox(options: {
  readonly open: boolean
  readonly sampleJson: string
  readonly onChange: (val: string) => void
  readonly onInspect: () => void
}) {
  if (!options.open) {
    return null
  }
  return (
    <div mix={pasteBox}>
      <TextAreaField
        id="insp-orch-sample-json"
        label="Sample JD Edwards JSON reply"
        value={options.sampleJson}
        rows={4}
        placeholder='{"ServiceRequest1":{"fs_DATABROWSE_F4201":{"data":{"gridData":{"rowset":[…]}}}}}'
        onChange={options.onChange}
      />
      <div>
        <Button
          size="sm"
          variant="secondary"
          disabled={options.sampleJson.trim() === ''}
          onPress={options.onInspect}
        >
          Inspect JSON reply
        </Button>
      </div>
    </div>
  )
}

function applyColumnsPatch(options: {
  readonly detected: DetectedReplyShape
  readonly columns: readonly DetectedColumn[]
  readonly bindingKey: string
  readonly binding: OrchestrationBinding
  readonly activeCardId: string
  readonly targetTable: TableTarget | undefined
  readonly onPatch: (patch: StackPatch) => void
}): string {
  if (
    options.detected.resultPath &&
    options.detected.resultPath !== (options.binding.resultPath ?? '')
  ) {
    options.onPatch({
      op: 'setOrchestration',
      key: options.bindingKey,
      binding: { ...options.binding, resultPath: options.detected.resultPath },
    })
  }
  const columns = toDetectedTableColumns(options.columns)
  if (options.targetTable !== undefined) {
    options.onPatch({
      op: 'addTableColumns',
      cardId: options.targetTable.cardId,
      tableId: options.targetTable.tableId,
      columns,
    })
    return `Added ${columns.length} ${columns.length === 1 ? 'column' : 'columns'} to "${options.targetTable.label}".`
  }
  options.onPatch({
    op: 'addBlock',
    cardId: options.activeCardId,
    block: {
      kind: 'table',
      id: `table-${options.bindingKey}`,
      title: options.binding.label,
      rowsPath: `${options.bindingKey}Result`,
      columns,
    },
  })
  return `Created a "${options.binding.label}" table with ${columns.length} columns.`
}

function renderTestInputsSection(options: {
  readonly inputs: readonly SuggestedTestInput[]
  readonly values: Readonly<Record<string, string>>
  readonly onChange: (name: string, value: string) => void
}) {
  if (options.inputs.length === 0) {
    return null
  }
  return (
    <div mix={testInputsBox}>
      <span mix={testInputsLabel}>Test inputs</span>
      {options.inputs.map((inp) => (
        <TextField
          key={inp.name}
          id={`insp-orch-test-${inp.name}`}
          label={humanizeColumnKey(inp.name)}
          value={options.values[inp.name] ?? inp.defaultValue}
          placeholder={inp.name}
          onChange={(val) => options.onChange(inp.name, val)}
        />
      ))}
    </div>
  )
}

function renderTestPanelHeader(options: {
  readonly canTestLive: boolean
  readonly isDataService: boolean
  readonly testing: boolean
  readonly pasteOpen: boolean
  readonly onTestLive: () => void
  readonly onTogglePaste: () => void
}) {
  const testLabel = options.isDataService ? 'Test table query' : 'Test lookup'
  return (
    <div mix={boxHeader}>
      <span mix={boxTitle}>Detect reply fields</span>
      <p mix={[muted, hint]}>
        {options.isDataService
          ? 'Queries this JD Edwards table or view via AIS Data Service and detects columns and formats.'
          : 'Runs this lookup and suggests readable column headings and formats (keeping JDE IDs as text).'}
      </p>
      <div mix={headerActions}>
        {options.canTestLive ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={options.testing}
            onPress={options.onTestLive}
          >
            {options.testing ? 'Testing…' : testLabel}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onPress={options.onTogglePaste}>
          {options.pasteOpen ? 'Hide JSON' : 'Paste sample JSON'}
        </Button>
      </div>
    </div>
  )
}

function collectTestInputMap(
  suggestedInputs: readonly SuggestedTestInput[],
  testValues: Readonly<Record<string, string>>,
): Record<string, string> {
  const inputMap: Record<string, string> = {}
  for (const inp of suggestedInputs) {
    const val = testValues[inp.name] ?? inp.defaultValue
    if (val.trim() !== '') {
      inputMap[inp.name] = val
    }
  }
  return inputMap
}

function buildTestLookupPayload(
  binding: OrchestrationBinding,
  suggestedInputs: readonly SuggestedTestInput[],
  testValues: Readonly<Record<string, string>>,
) {
  const inputMap = collectTestInputMap(suggestedInputs, testValues)
  return binding.inputFormat === 'generic' ? inputMap : toInputs(inputMap)
}

function createFactsBlockPatch(
  columns: readonly DetectedColumn[],
  bindingKey: string,
  binding: OrchestrationBinding,
  activeCardId: string,
): StackPatch {
  return {
    op: 'addBlock',
    cardId: activeCardId,
    block: buildFactsBlockFromDetected({
      id: `facts-${bindingKey}`,
      title: `${binding.label} details`,
      statePrefix: `${bindingKey}Result`,
      columns,
    }),
  }
}

function toggleKeyInSet(current: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(current)
  if (next.has(key)) {
    next.delete(key)
  } else {
    next.add(key)
  }
  return next
}

interface TestPanelState {
  testing: boolean
  lastKey: string
  detected: DetectedReplyShape | undefined
  selectedKeys: Set<string>
  errorText: string | undefined
  addedMessage: string | undefined
  selectedTableId: string
  pasteOpen: boolean
  sampleJson: string
  testValues: Record<string, string>
}

function resetTestPanelState(st: TestPanelState, bindingKey: string): void {
  st.lastKey = bindingKey
  st.detected = undefined
  st.selectedKeys = new Set<string>()
  st.errorText = undefined
  st.addedMessage = undefined
  st.pasteOpen = false
  st.sampleJson = ''
  st.testValues = {}
}

function createInitialTestPanelState(): TestPanelState {
  return {
    testing: false,
    lastKey: '',
    detected: undefined,
    selectedKeys: new Set<string>(),
    errorText: undefined,
    addedMessage: undefined,
    selectedTableId: '',
    pasteOpen: false,
    sampleJson: '',
    testValues: {},
  }
}

async function runLiveTestLookup(
  st: TestPanelState,
  props: OrchestrationTestPanelProps,
  suggestedInputs: readonly SuggestedTestInput[],
  applyDetected: (shape: DetectedReplyShape | undefined) => void,
  onRender: () => void,
): Promise<void> {
  if (props.enterpriseOne === undefined || props.binding.mode !== 'query') {
    return
  }
  st.testing = true
  st.errorText = undefined
  st.addedMessage = undefined
  onRender()
  try {
    let raw: unknown
    if (props.binding.dataService !== undefined) {
      if (!props.enterpriseOne.client.callAISService) {
        throw new Error(
          'This EnterpriseOne host does not expose AIS Data Service (/dataservice.ais).',
        )
      }
      const inputMap = collectTestInputMap(suggestedInputs, st.testValues)
      const dsPayload = buildDataServicePayload(props.binding.dataService, inputMap)
      raw = await props.enterpriseOne.client.callAISService(AIS_DATA_SERVICE, dsPayload, {
        version: SERVICE_VERSION_2,
      })
    } else {
      const payload = buildTestLookupPayload(props.binding, suggestedInputs, st.testValues)
      raw = await props.enterpriseOne.client.invoke(props.binding.name, payload)
    }
    const shape = detectReplyShape(raw)
    let enriched = shape
    if (shape.columns.length > 0 && props.enterpriseOne.client.callAISService !== undefined) {
      try {
        const jargon = await fetchJargonLabels(
          props.enterpriseOne.client,
          shape.columns.map((c) => c.key),
        )
        if (Object.keys(jargon).length > 0) {
          enriched = { ...shape, columns: applyJargonLabelsToColumns(shape.columns, jargon) }
        }
      } catch {
        // Environments without /jargon.ais keep humanized alias labels.
      }
    }
    applyDetected(enriched)
  } catch (caught: unknown) {
    st.errorText = caught instanceof Error ? caught.message : String(caught)
    applyDetected(undefined)
  } finally {
    st.testing = false
    onRender()
  }
}

/** Runs a read-only orchestration live or parses pasted AIS JSON to detect rowset paths & columns. */
export function OrchestrationTestPanel(handle: Handle<OrchestrationTestPanelProps>) {
  const st = createInitialTestPanelState()
  const onRender = () => requestRender(handle)

  function applyDetectedShape(shape: DetectedReplyShape | undefined) {
    st.detected = shape
    st.selectedKeys = shape ? defaultSelectedColumnKeys(shape.columns) : new Set<string>()
    if (shape?.sampleRows && shape.sampleRows.length > 0 && handle.props.onPreviewData) {
      handle.props.onPreviewData(
        buildPreviewEntries(handle.props.spec, handle.props.bindingKey, shape.sampleRows),
      )
    }
  }

  function inspectPastedSample() {
    st.errorText = undefined
    st.addedMessage = undefined
    try {
      applyDetectedShape(detectReplyShape(JSON.parse(st.sampleJson) as unknown))
    } catch (caught: unknown) {
      st.errorText = caught instanceof Error ? caught.message : 'Enter valid JSON from JD Edwards.'
      applyDetectedShape(undefined)
    }
    onRender()
  }

  return () => {
    const { bindingKey, binding, activeCardId, spec, enterpriseOne, onPatch } = handle.props
    if (bindingKey !== st.lastKey) {
      resetTestPanelState(st, bindingKey)
    }
    const card = spec.cards.find((entry) => entry.id === activeCardId)
    const tables: TableTarget[] = []
    if (card !== undefined) {
      collectTablesOnCard(card.blocks, card.id, tables)
    }
    const targetTable = tables.find((t) => t.tableId === st.selectedTableId) ?? tables[0]
    const suggestedInputs =
      binding.mode === 'query' ? collectSuggestedTestInputs(spec, bindingKey, binding) : []
    const chosenCols = (st.detected?.columns ?? []).filter((col) => st.selectedKeys.has(col.key))

    return (
      <div mix={box}>
        {renderTestPanelHeader({
          canTestLive: binding.mode === 'query' && enterpriseOne !== undefined,
          isDataService: binding.dataService !== undefined,
          testing: st.testing,
          pasteOpen: st.pasteOpen,
          onTestLive: () =>
            void runLiveTestLookup(st, handle.props, suggestedInputs, applyDetectedShape, onRender),
          onTogglePaste: () => {
            st.pasteOpen = !st.pasteOpen
            onRender()
          },
        })}
        {binding.mode === 'query' && enterpriseOne !== undefined
          ? renderTestInputsSection({
              inputs: suggestedInputs,
              values: st.testValues,
              onChange: (name, value) => {
                st.testValues = { ...st.testValues, [name]: value }
                onRender()
              },
            })
          : null}
        {renderSamplePasteBox({
          open: st.pasteOpen,
          sampleJson: st.sampleJson,
          onChange: (val) => {
            st.sampleJson = val
            onRender()
          },
          onInspect: inspectPastedSample,
        })}
        {st.errorText ? (
          <Banner tone="danger" headline="Inspection failed" guidance={st.errorText} />
        ) : null}
        {st.detected
          ? renderDetectedResults({
              detected: st.detected,
              selectedKeys: st.selectedKeys,
              bindingKey,
              binding,
              tables,
              targetTable,
              addedMessage: st.addedMessage,
              onToggleColumn: (key) => {
                st.selectedKeys = toggleKeyInSet(st.selectedKeys, key)
                onRender()
              },
              onSelectAllColumns: () => {
                st.selectedKeys = new Set((st.detected?.columns ?? []).map((col) => col.key))
                onRender()
              },
              onClearColumns: () => {
                st.selectedKeys = new Set<string>()
                onRender()
              },
              onSelectTable: (tableId) => {
                st.selectedTableId = tableId
                onRender()
              },
              onApplyColumns: () => {
                if (st.detected && chosenCols.length > 0) {
                  st.addedMessage = applyColumnsPatch({
                    detected: st.detected,
                    columns: chosenCols,
                    bindingKey,
                    binding,
                    activeCardId,
                    targetTable,
                    onPatch,
                  })
                  onRender()
                }
              },
              onCreateFacts: () => {
                if (chosenCols.length > 0) {
                  onPatch(createFactsBlockPatch(chosenCols, bindingKey, binding, activeCardId))
                  st.addedMessage = `Created a "${binding.label} details" facts block.`
                  onRender()
                }
              },
              onPatch,
            })
          : null}
      </div>
    )
  }
}

const box = css({
  display: 'grid',
  gap: '8px',
  padding: '10px 12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const boxHeader = css({
  display: 'grid',
  gap: '6px',
})
const boxTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const hint = css({ margin: 0, fontSize: typeScale.xs, lineHeight: 1.4 })
const resultsBox = css({ display: 'grid', gap: '8px', paddingTop: '4px' })
const summaryRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const summaryLine = css({ margin: 0, fontSize: typeScale.xs, color: color.text })
const selectLinks = css({ display: 'inline-flex', gap: '6px' })
const tinyLinkBtn = css({
  appearance: 'none',
  margin: 0,
  padding: '1px 4px',
  border: 'none',
  background: 'transparent',
  fontFamily: 'inherit',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.brand,
  cursor: 'pointer',
  borderRadius: '3px',
  '&:hover': { background: color.brandTint },
  '&:focus-visible': { outline: `2px solid ${color.focus}` },
})
const pathRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  padding: '6px 8px',
  borderRadius: '5px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
const pathCode = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.text,
  wordBreak: 'break-all',
})
const matchedTag = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.successText,
})
const chipList = css({ display: 'flex', flexWrap: 'wrap', gap: '4px' })
const colChip = css({
  appearance: 'none',
  margin: 0,
  fontFamily: 'inherit',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  padding: '3px 7px',
  borderRadius: '5px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  fontSize: typeScale.xxs,
  cursor: 'pointer',
  transition: 'border-color 100ms ease, background-color 100ms ease, opacity 100ms ease',
  '&:focus-visible': { outline: `2px solid ${color.focus}` },
})
const colChipActive = css({
  borderColor: color.brand,
  background: color.brandTint,
})
const colChipOff = css({
  opacity: 0.6,
  '&:hover': { opacity: 1, borderColor: color.borderStrong },
})
const colChipLabel = css({ fontWeight: 600, color: color.text })
const colChipKey = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.textSecondary,
})
const savedNote = css({
  margin: 0,
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.successText,
})
const headerActions = css({ display: 'flex', flexWrap: 'wrap', gap: '6px' })
const pasteBox = css({ display: 'grid', gap: '8px' })
const testInputsBox = css({
  display: 'grid',
  gap: '6px',
  padding: '8px',
  borderRadius: '5px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
const testInputsLabel = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
})
const applyBtns = css({ display: 'flex', flexWrap: 'wrap', gap: '6px' })
const fmtTag = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.accent,
  background: color.surfaceSubtle,
  borderRadius: '4px',
  padding: '0 4px',
})
