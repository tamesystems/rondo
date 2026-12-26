import { css, type Handle, type RemixNode } from 'remix/component'

import type {
  DiscoveredOrchestration,
  FormServiceActionCode,
  OrchestrationClient,
} from '@tamesystems/rondo-host'
import {
  buildFactsBlockFromDetected,
  createStudioJdeMetadataFacade,
  createUniqueId,
  detectReplyShape,
  toDetectedTableColumns,
  type DataServiceQuerySpec,
  type DeclaredOrchestrationInput,
  type DetectedReplyShape,
  type JdeObjectCatalogEntry,
  type OrchestrationBinding,
  type OrchestrationInputFormat,
  type OrchestrationMode,
  type StackAction,
  type StackBlock,
  type StackSpec,
  type StudioJdeMetadataFacade,
} from '@tamesystems/rondo-stacks'
import { submitControlError } from './EnterpriseInspectors.tsx'
import { DataServiceCatalogSearch } from './JdeMetadataPanels.tsx'
import {
  Banner,
  Button,
  color,
  font,
  Icon,
  ModalDialog,
  muted,
  requestRender,
  SelectField,
  SwitchField,
  TextAreaField,
  TextField,
  ToggleButton,
  typeScale,
} from '@tamesystems/rondo-ui'

export interface AddOrchestrationModalProps {
  readonly client: OrchestrationClient
  readonly metadataFacade?: StudioJdeMetadataFacade | undefined
  readonly existingKeys: readonly string[]
  readonly initialSourceKind?: 'orchestration' | 'dataService' | 'formService' | undefined
  readonly onAdd: (
    key: string,
    binding: OrchestrationBinding,
    detected?: DetectedReplyShape,
  ) => void
  readonly onGenerateCard?:
    | ((orch: DiscoveredOrchestration, mode: OrchestrationMode, target: 'e1' | 'android') => void)
    | undefined
  readonly onClose: () => void
}

/** Parses pasted sample AIS reply JSON safely and detects rowset/field structure. */
export function parseSampleAisJson(raw: string): {
  readonly detected?: DetectedReplyShape | undefined
  readonly error?: string | undefined
} {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    const detected = detectReplyShape(parsed)
    if (detected === undefined) {
      return { error: 'Valid JSON, but no JDE rowset or fields were detected.' }
    }
    return { detected }
  } catch {
    return { error: 'Invalid JSON — paste a full AIS reply object from Orchestrator Studio.' }
  }
}

function isRowsetShape(detected: DetectedReplyShape): boolean {
  return detected.resultPath !== undefined || detected.rowCount > 1
}

/** Wires a newly added orchestration + detected sample AIS reply into a card with a Table or Facts block. */
export function applyDetectedOrchestrationToSpec(
  spec: StackSpec,
  cardId: string,
  key: string,
  binding: OrchestrationBinding,
  detected: DetectedReplyShape,
): { readonly spec: StackSpec; readonly blockId: string } {
  const targetCard = spec.cards.find((c) => c.id === cardId) ?? spec.cards[0]
  if (targetCard === undefined) {
    return {
      spec: { ...spec, orchestrations: { ...spec.orchestrations, [key]: binding } },
      blockId: '',
    }
  }
  const rowset = isRowsetShape(detected)
  const existingState = new Set(Object.keys(spec.initialState))
  const stateKey = createUniqueId('', rowset ? `${key}Rows` : `${key}Record`, existingState)
  const existingBlockIds = new Set(targetCard.blocks.map((b) => b.id))
  const blockId = createUniqueId(rowset ? 'tbl-' : 'facts-', key, existingBlockIds)
  const nextBlock: StackBlock = rowset
    ? {
        kind: 'table',
        id: blockId,
        title: binding.label,
        rowsPath: stateKey,
        columns: toDetectedTableColumns(detected.columns),
        searchable: true,
        sortable: true,
        exportable: true,
        qbeRow: true,
      }
    : buildFactsBlockFromDetected({
        id: blockId,
        title: binding.label,
        statePrefix: stateKey,
        columns: detected.columns,
      })
  const autoLoadStep: StackAction | undefined =
    binding.mode === 'query'
      ? {
          type: 'callOrchestration',
          binding: key,
          inputs: Object.fromEntries((binding.declaredInputs ?? []).map((inp) => [inp.name, ''])),
          targetStateKey: stateKey,
        }
      : undefined
  const nextCards = spec.cards.map((card) =>
    card.id === targetCard.id
      ? {
          ...card,
          ...(autoLoadStep !== undefined
            ? { onEnter: [...(card.onEnter ?? []), autoLoadStep] }
            : {}),
          blocks: [...card.blocks, nextBlock],
        }
      : card,
  )
  return {
    blockId,
    spec: {
      ...spec,
      orchestrations: { ...spec.orchestrations, [key]: binding },
      initialState: {
        ...spec.initialState,
        [stateKey]: rowset ? [] : {},
      },
      cards: nextCards,
    },
  }
}

function labelFromName(name: string): string {
  return name
    .replace(/^DEMO_ORCH_|^ORCH_/i, '')
    .replaceAll('_', ' ')
    .trim()
}

function filterDiscoveredOrchestrations(
  discovered: readonly DiscoveredOrchestration[],
  query: string,
): readonly DiscoveredOrchestration[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') {
    return discovered
  }
  return discovered.filter(
    (item) =>
      item.name.toLowerCase().includes(needle) ||
      (item.description ?? '').toLowerCase().includes(needle),
  )
}

function sampleOrchestration(name: string, description: string): DiscoveredOrchestration {
  return { name, description, inputFormat: 'JDE Standard', inputs: [] }
}

/** Read-only orchestrations the sample apps call, offered when the session cannot list its own. */
const SAMPLE_ORCHESTRATIONS: readonly DiscoveredOrchestration[] = [
  sampleOrchestration('ORCH_GET_ITEM_AVAILABILITY', 'Sample · on-hand stock for an item'),
  sampleOrchestration('ORCH_GET_OPEN_PO_LINES', 'Sample · open purchase order lines'),
  sampleOrchestration('ORCH_GET_CYCLE_COUNT_LINES', 'Sample · cycle count lines to count'),
]

function renderOrchestrationChoices(
  label: string,
  items: readonly DiscoveredOrchestration[],
  pickedName: string,
  onPick: (item: DiscoveredOrchestration) => void,
) {
  return (
    <div role="group" aria-label={label} mix={discoverList}>
      {items.map((item) => (
        <ToggleButton
          key={item.name}
          variant="card"
          pressed={item.name === pickedName}
          onToggle={() => onPick(item)}
        >
          <div mix={discoverItemTop}>
            <strong mix={discoverName}>{item.name}</strong>
            {item.inputs.length > 0 ? (
              <span mix={discoverInputBadge}>
                {`${item.inputs.length} ${item.inputs.length === 1 ? 'input' : 'inputs'}`}
              </span>
            ) : null}
          </div>
          {item.description ? <span mix={[muted, hintText]}>{item.description}</span> : null}
        </ToggleButton>
      ))}
    </div>
  )
}

function renderDiscoverySection(options: {
  readonly supported: boolean
  readonly loading: boolean
  readonly error: string | undefined
  readonly discovered: readonly DiscoveredOrchestration[]
  readonly filterQuery: string
  readonly pickedName: string
  readonly onFilterChange: (value: string) => void
  readonly onDiscover: () => void
  readonly onPick: (item: DiscoveredOrchestration) => void
}) {
  if (!options.supported) {
    return (
      <div mix={discoverBox}>
        <p mix={[muted, hintText]}>
          {"This session can't list orchestrations. Pick a sample, or type a name below."}
        </p>
        {renderOrchestrationChoices(
          'Sample orchestrations',
          SAMPLE_ORCHESTRATIONS,
          options.pickedName,
          options.onPick,
        )}
      </div>
    )
  }
  const filtered = filterDiscoveredOrchestrations(options.discovered, options.filterQuery)
  return (
    <div mix={discoverBox}>
      <div mix={discoverRow}>
        <span mix={discoverLabel}>Browse EnterpriseOne orchestrations</span>
        <Button
          size="sm"
          variant="secondary"
          disabled={options.loading}
          onPress={options.onDiscover}
        >
          {options.loading ? 'Discovering…' : 'Discover'}
        </Button>
      </div>
      {options.error ? (
        <Banner tone="warning" headline="Could not load catalog" guidance={options.error} />
      ) : null}
      {options.discovered.length > 0 ? (
        <>
          <TextField
            id="add-orch-filter"
            label="Filter orchestrations"
            value={options.filterQuery}
            hint="Search by name or description."
            onChange={options.onFilterChange}
          />
          {filtered.length > 0 ? (
            renderOrchestrationChoices(
              'EnterpriseOne orchestrations',
              filtered,
              options.pickedName,
              options.onPick,
            )
          ) : (
            <p mix={[muted, hintText]}>
              {`No orchestrations match "${options.filterQuery.trim()}".`}
            </p>
          )}
        </>
      ) : null}
    </div>
  )
}

function buildOrchestrationBinding(options: {
  readonly orchName: string
  readonly label: string
  readonly mode: OrchestrationMode
  readonly inputFormat: OrchestrationInputFormat
  readonly confirmMessage: string
  readonly resultPath?: string | undefined
  readonly declaredInputs: readonly DeclaredOrchestrationInput[]
  readonly existingKeys: readonly string[]
}): { readonly key: string; readonly binding: OrchestrationBinding } | undefined {
  const cleanName = options.orchName.trim()
  if (cleanName === '') {
    return undefined
  }
  const displayLabel = options.label.trim() || labelFromName(cleanName) || cleanName
  const key = createUniqueId('', displayLabel, new Set(options.existingKeys))
  const cleanResultPath = options.resultPath?.trim() ?? ''
  const binding: OrchestrationBinding = {
    name: cleanName,
    label: displayLabel,
    mode: options.mode,
    inputFormat: options.inputFormat,
    ...(cleanResultPath !== '' ? { resultPath: cleanResultPath } : {}),
    ...(options.declaredInputs.length > 0 ? { declaredInputs: options.declaredInputs } : {}),
    ...(options.mode === 'mutation'
      ? {
          confirmMessage:
            options.confirmMessage.trim() ||
            `EnterpriseOne will run ${cleanName} and update live records immediately.`,
        }
      : {}),
  }
  return { key, binding }
}

const DATA_SERVICE_PRESETS: readonly {
  readonly id: string
  readonly label: string
  readonly targetName: string
  readonly targetType: 'table' | 'view'
  readonly returnControlIDs: string
}[] = [
  {
    id: 'F4108',
    label: 'F4108 — Lot Master Expirations & Status',
    targetName: 'F4108',
    targetType: 'table',
    returnControlIDs: 'F4108.MCU|F4108.LOTN|F4108.ITM|F4108.LOTS|F4108.MMEJ|F4108.UPMJ',
  },
  {
    id: 'F4201',
    label: 'F4201 — Sales Order Header',
    targetName: 'F4201',
    targetType: 'table',
    returnControlIDs: 'F4201.DOCO|F4201.DCTO|F4201.AN8|F4201.MCU|F4201.HOLD|F4201.OTOT|F4201.CRCD',
  },
  {
    id: 'F41021',
    label: 'F41021 — Item Location Balances',
    targetName: 'F41021',
    targetType: 'table',
    returnControlIDs: 'F41021.ITM|F41021.MCU|F41021.LOCN|F41021.LOTN|F41021.PQOH|F41021.PCOM',
  },
  {
    id: 'F03B11',
    label: 'F03B11 — Customer Ledger (A/R)',
    targetName: 'F03B11',
    targetType: 'table',
    returnControlIDs:
      'F03B11.AN8|F03B11.DOC|F03B11.DCT|F03B11.AG|F03B11.AAP|F03B11.CRCD|F03B11.DDJ',
  },
  {
    id: 'F0101',
    label: 'F0101 — Address Book Master',
    targetName: 'F0101',
    targetType: 'table',
    returnControlIDs: 'F0101.AN8|F0101.ALPH|F0101.AT1|F0101.TAX|F0101.MCU',
  },
  {
    id: 'F4311',
    label: 'F4311 — Purchase Order Detail',
    targetName: 'F4311',
    targetType: 'table',
    returnControlIDs: 'F4311.DOCO|F4311.DCTO|F4311.LNID|F4311.LITM|F4311.UOPN|F4311.MCU|F4311.LOCN',
  },
  {
    id: 'F4801',
    label: 'F4801 — Work Order Master',
    targetName: 'F4801',
    targetType: 'table',
    returnControlIDs: 'F4801.DOCO|F4801.MCU|F4801.LITM|F4801.UORG|F4801.SOQS|F4801.SRST',
  },
  {
    id: 'F0411',
    label: 'F0411 — Accounts Payable Ledger',
    targetName: 'F0411',
    targetType: 'table',
    returnControlIDs: 'F0411.DOC|F0411.AN8|F0411.VINV|F0411.AG|F0411.AAP|F0411.PSTC',
  },
]

/** Builds a generalized DataBrowse starter binding for any JDE table or business view (`F*` / `V*`). */
export function buildDataServiceBinding(options: {
  readonly targetName: string
  readonly targetType: 'table' | 'view'
  readonly label: string
  readonly returnControlIDs: string
  readonly maxPageSize: string
  readonly existingKeys: readonly string[]
}): { readonly key: string; readonly binding: OrchestrationBinding } | undefined {
  const cleanTarget = options.targetName.trim().toUpperCase()
  if (cleanTarget === '') {
    return undefined
  }
  const displayLabel = options.label.trim() || `Browse ${cleanTarget}`
  const key = createUniqueId('', displayLabel, new Set(options.existingKeys))
  const parsedMax = Number.parseInt(options.maxPageSize, 10)
  const normalizedCols = options.returnControlIDs
    .split(/[|,]/)
    .map((col) => col.trim().toUpperCase())
    .filter((col) => col !== '')
    .map((col) => (col.includes('.') ? col : `${cleanTarget}.${col}`))
    .join('|')
  const dataService: DataServiceQuerySpec = {
    targetName: cleanTarget,
    targetType: options.targetType,
    maxPageSize: Number.isInteger(parsedMax) && parsedMax > 0 ? Math.min(parsedMax, 500) : 100,
    ...(normalizedCols !== '' ? { returnControlIDs: normalizedCols } : {}),
  }
  return {
    key,
    binding: {
      name: `DATASERVICE_${cleanTarget}`,
      label: displayLabel,
      mode: 'query',
      inputFormat: 'inputs',
      dataService,
      resultPath: `fs_DATABROWSE_${cleanTarget}.data.gridData.rowset`,
    },
  }
}

/** Lists the first five return columns with their Data Dictionary title and where it came from. */
async function previewColumns(
  st: OrchModalFormState,
  facade: StudioJdeMetadataFacade,
  onRender: () => void,
): Promise<void> {
  const cols = st.dsReturnCols
  onRender()
  const aliases = cols.split('|').flatMap((id) => id.split('.').pop()?.trim() || [])
  const rows = await Promise.all(
    [...new Set(aliases)].slice(0, 5).map(async (alias) => {
      const dd = await facade.lookupDataDictionaryAlias(alias)
      if (dd.status === 'ok') {
        return `${alias} · ${dd.data.label} · Live`
      }
      const sample = dd.status === 'empty' ? undefined : dd.fallback
      return sample ? `${alias} · ${sample.label} · Sample` : alias
    }),
  )
  if (st.dsReturnCols === cols) {
    st.dsPreview = rows
    onRender()
  }
}

async function searchForms(
  st: OrchModalFormState,
  facade: StudioJdeMetadataFacade,
  query: string,
  onRender: () => void,
): Promise<void> {
  st.fsSearch = query
  onRender()
  const found = await facade.searchCatalogObjects(query, { objectKind: 'form', maxPageSize: 8 })
  if (st.fsSearch === query) {
    st.fsFound = 'data' in found ? found.data : (found.fallback ?? [])
    st.fsNote = 'message' in found ? found.message : undefined
    onRender()
  }
}

function Advanced(handle: Handle<{ children: RemixNode }>) {
  return () => (
    <details mix={advancedSection}>
      <summary mix={advancedSummary}>
        <Icon name="chevronRight" size={14} />
        Advanced
      </summary>
      <div mix={formGrid}>{handle.props.children}</div>
    </details>
  )
}

function renderDataServiceForm(options: {
  readonly targetName: string
  readonly targetType: 'table' | 'view'
  readonly label: string
  readonly returnControlIDs: string
  readonly maxPageSize: string
  readonly preview: readonly string[]
  readonly metadataFacade: StudioJdeMetadataFacade
  readonly onApplyPreset: (preset: (typeof DATA_SERVICE_PRESETS)[number]) => void
  readonly onPickCatalogObject: (entry: JdeObjectCatalogEntry) => void
  readonly onTargetName: (v: string) => void
  readonly onTargetType: (v: 'table' | 'view') => void
  readonly onLabel: (v: string) => void
  readonly onReturnControlIDs: (v: string) => void
  readonly onMaxPageSize: (v: string) => void
}) {
  const tableOptions = (
    <>
      <SelectField
        id="add-ds-preset"
        label="Quick JDE table preset"
        value=""
        options={[
          { value: '', label: 'Choose common JD Edwards table…' },
          ...DATA_SERVICE_PRESETS.map((p) => ({ value: p.id, label: p.label })),
        ]}
        onChange={(id) => {
          const match = DATA_SERVICE_PRESETS.find((p) => p.id === id)
          if (match) {
            options.onApplyPreset(match)
          }
        }}
      />
      <SelectField
        id="add-ds-type"
        label="Object type"
        value={options.targetType}
        options={[
          { value: 'table', label: 'Table (F-table)' },
          { value: 'view', label: 'Business View (V-view)' },
        ]}
        onChange={(v) => options.onTargetType(v === 'view' ? 'view' : 'table')}
      />
    </>
  )
  return (
    <>
      <p mix={[muted, hintText]}>
        Read a JD Edwards table or business view without creating an orchestration.
      </p>
      <DataServiceCatalogSearch
        metadataFacade={options.metadataFacade}
        selectedObjectName={options.targetName}
        onPickObject={options.onPickCatalogObject}
      />
      <TextField
        id="add-ds-target"
        label="JD Edwards table or business view"
        value={options.targetName}
        hint="For example F4201 or V4211A."
        onChange={options.onTargetName}
      />
      <ul aria-label="Column preview" hidden={options.preview.length === 0} mix={[muted, hintText]}>
        {options.preview.map((row) => (
          <li key={row}>{row}</li>
        ))}
      </ul>
      <Advanced>
        {tableOptions}
        <TextField
          id="add-ds-label"
          label="Display label (optional)"
          value={options.label}
          hint="For example Browse Sales Order Header."
          onChange={options.onLabel}
        />
        <TextField
          id="add-ds-cols"
          label="Columns to return (pipe-separated, optional)"
          value={options.returnControlIDs}
          hint="For example F4201.DOCO|F4201.DCTO|F4201.OTOT."
          onChange={options.onReturnControlIDs}
        />
        <TextField
          id="add-ds-max"
          label="Max rows per query"
          value={options.maxPageSize}
          hint="For example 100."
          onChange={options.onMaxPageSize}
        />
      </Advanced>
    </>
  )
}

const FORM_SERVICE_PRESETS: readonly {
  readonly id: string
  readonly label: string
  readonly formName: string
  readonly version: string
  readonly action: FormServiceActionCode
  readonly returnControlIDs: string
  readonly submitControlId: string
}[] = [
  {
    id: 'P01012_W01012B',
    label: 'P01012_W01012B — Work With Addresses (Read)',
    formName: 'P01012_W01012B',
    version: 'ZJDE0001',
    action: 'R',
    returnControlIDs: '19|20|50',
    submitControlId: '',
  },
  {
    id: 'P4101_W4101E',
    label: 'P4101_W4101E — Work With Item Master (Read)',
    formName: 'P4101_W4101E',
    version: 'ZJDE0001',
    action: 'R',
    returnControlIDs: '123|9|114',
    submitControlId: '',
  },
  {
    id: 'P4113_W4113A',
    label: 'P4113_W4113A — Inventory Transfers (Create)',
    formName: 'P4113_W4113A',
    version: 'ZJDE0001',
    action: 'C',
    returnControlIDs: '15',
    submitControlId: '12',
  },
  {
    id: 'P4312_W4312F',
    label: 'P4312_W4312F — Purchase Order Receipts (Create)',
    formName: 'P4312_W4312F',
    version: 'ZJDE0001',
    action: 'C',
    returnControlIDs: '15',
    submitControlId: '4',
  },
  {
    id: 'P41240_W41240A',
    label: 'P41240_W41240A — Cycle Count Entry (Update)',
    formName: 'P41240_W41240A',
    version: 'ZJDE0001',
    action: 'U',
    returnControlIDs: '15',
    submitControlId: '12',
  },
  {
    id: 'P4210_W4210A',
    label: 'P4210_W4210A — Sales Order Entry (Update)',
    formName: 'P4210_W4210A',
    version: 'ZJDE0001',
    action: 'U',
    returnControlIDs: '15',
    submitControlId: '12',
  },
]

/** Builds a generalized Form Service starter binding for any JDE application/form (`P*_W*`). */
export function buildFormServiceBinding(options: {
  readonly formName: string
  readonly version: string
  readonly action: FormServiceActionCode
  readonly label: string
  readonly returnControlIDs: string
  readonly submitControlId: string
  readonly maxPageSize: string
  readonly existingKeys: readonly string[]
}): { readonly key: string; readonly binding: OrchestrationBinding } | undefined {
  const cleanForm = options.formName.trim().toUpperCase()
  if (cleanForm === '' || submitControlError(options.action, options.submitControlId)) {
    return undefined
  }
  const displayLabel = options.label.trim() || `Form ${cleanForm}`
  const key = createUniqueId('', displayLabel, new Set(options.existingKeys))
  const parsedMax = Number.parseInt(options.maxPageSize, 10)
  const formBase = {
    formName: cleanForm,
    ...(options.version.trim() !== '' ? { version: options.version.trim() } : {}),
    ...(options.returnControlIDs.trim() !== ''
      ? { returnControlIDs: options.returnControlIDs.trim() }
      : {}),
    ...(Number.isInteger(parsedMax) && parsedMax > 0
      ? { maxPageSize: Math.min(parsedMax, 500) }
      : {}),
  }
  const binding: OrchestrationBinding =
    options.action === 'R'
      ? {
          name: `FORMSERVICE_${cleanForm}`,
          label: displayLabel,
          mode: 'query',
          inputFormat: 'inputs',
          formService: { ...formBase, formServiceAction: 'R' },
        }
      : {
          name: `FORMSERVICE_${cleanForm}`,
          label: displayLabel,
          mode: 'mutation',
          inputFormat: 'inputs',
          formService: {
            ...formBase,
            formServiceAction: options.action,
            submitControlId: options.submitControlId.trim(),
          },
          confirmMessage: `EnterpriseOne will submit ${cleanForm} and update live records immediately.`,
        }
  return { key, binding }
}

function renderFormServiceModalFields(
  st: OrchModalFormState,
  facade: StudioJdeMetadataFacade,
  onRender: () => void,
) {
  const pickForm = (entry: JdeObjectCatalogEntry) => {
    st.fsFormName = entry.objectName
    onRender()
  }
  return (
    <>
      <p mix={[muted, hintText]}>
        Read or update a JD Edwards form without creating an orchestration.
      </p>
      {st.fsAction !== 'R' ? (
        <Banner tone="warning" headline="Writes to JD Edwards: operators confirm every submit" />
      ) : null}
      <TextField
        id="add-fs-search"
        label="Search JD Edwards forms"
        value={st.fsSearch}
        hint={st.fsNote ?? 'Search by program or title, then pick a form.'}
        onChange={(v) => void searchForms(st, facade, v, onRender)}
      />
      {st.fsFound.length > 0 ? (
        <div role="group" aria-label="Matching forms" mix={discoverList}>
          {st.fsFound.map((entry) => (
            <Button
              key={entry.objectName}
              size="sm"
              variant="ghost"
              onPress={() => pickForm(entry)}
            >
              {`${entry.objectName} — ${entry.title}`}
            </Button>
          ))}
        </div>
      ) : null}
      <SelectField
        id="add-fs-preset"
        label="Quick E1 form preset"
        value=""
        options={[
          { value: '', label: 'Choose common JD Edwards form…' },
          ...FORM_SERVICE_PRESETS.map((p) => ({ value: p.id, label: p.label })),
        ]}
        onChange={(id) => {
          const match = FORM_SERVICE_PRESETS.find((p) => p.id === id)
          if (match) {
            st.fsFormName = match.formName
            st.fsVersion = match.version
            st.fsAction = match.action
            st.fsLabel = match.label
            st.fsReturnCols = match.returnControlIDs
            st.fsSubmitControl = match.submitControlId
            onRender()
          }
        }}
      />
      <TextField
        id="add-fs-form"
        label="E1 Form Name (App_Form)"
        value={st.fsFormName}
        hint="Application and form, for example P4101_W4101E."
        onChange={(v) => {
          st.fsFormName = v
          onRender()
        }}
      />
      <SelectField
        id="add-fs-action"
        label="Form Service action"
        value={st.fsAction}
        options={[
          { value: 'R', label: 'Read (no changes)' },
          { value: 'C', label: 'Create: writes to JDE' },
          { value: 'U', label: 'Update: writes to JDE' },
          { value: 'D', label: 'Delete: writes to JDE' },
        ]}
        onChange={(v) => {
          st.fsAction = v === 'C' || v === 'U' || v === 'D' ? v : 'R'
          st.fsSubmitControl = st.fsAction === 'R' ? '' : st.fsSubmitControl.trim() || '12'
          onRender()
        }}
      />
      <Advanced>
        {st.fsAction !== 'R' ? (
          <TextField
            id="add-fs-submit-ctrl"
            label="OK button control ID"
            value={st.fsSubmitControl}
            hint="Control ID of the form's OK button, usually 12."
            error={submitControlError(st.fsAction, st.fsSubmitControl)}
            onChange={(v) => {
              st.fsSubmitControl = v
              onRender()
            }}
          />
        ) : null}
        <TextField
          id="add-fs-label"
          label="Display label (optional)"
          value={st.fsLabel}
          hint="For example Item Master Inquiry."
          onChange={(v) => {
            st.fsLabel = v
            onRender()
          }}
        />
        <TextField
          id="add-fs-version"
          label="Form version (optional)"
          value={st.fsVersion}
          hint="For example ZJDE0001. Leave blank for the default version."
          onChange={(v) => {
            st.fsVersion = v
            onRender()
          }}
        />
        <TextField
          id="add-fs-retcols"
          label="Return Control IDs (optional)"
          value={st.fsReturnCols}
          hint="Control IDs separated by |, for example 19|20|50."
          onChange={(v) => {
            st.fsReturnCols = v
            onRender()
          }}
        />
        <TextField
          id="add-fs-max"
          type="number"
          label="Max grid rows"
          value={st.fsMaxRows}
          hint="Up to 500 rows."
          onChange={(v) => {
            st.fsMaxRows = v
            onRender()
          }}
        />
      </Advanced>
    </>
  )
}

interface OrchModalFormState {
  sourceKind: 'orchestration' | 'dataService' | 'formService'
  orchName: string
  orchLabel: string
  dsLabel: string
  fsLabel: string
  mode: OrchestrationMode
  inputFormat: OrchestrationInputFormat
  confirmMessage: string
  declaredInputs: readonly DeclaredOrchestrationInput[]
  selectedDiscovered: DiscoveredOrchestration | undefined
  generateTarget: 'e1' | 'android'
  sampleJson: string
  autoWireBlock: boolean
  dsTargetName: string
  dsTargetType: 'table' | 'view'
  dsReturnCols: string
  dsMaxRows: string
  fsFormName: string
  fsMaxRows: string
  fsVersion: string
  fsAction: FormServiceActionCode
  fsReturnCols: string
  fsSubmitControl: string
  fsSearch: string
  fsFound: readonly JdeObjectCatalogEntry[]
  fsNote: string | undefined
  dsPreview: readonly string[]
  discovering: boolean
  discoverError: string | undefined
  discovered: readonly DiscoveredOrchestration[]
  filterQuery: string
}

function renderSampleReplySection(st: OrchModalFormState, onRender: () => void) {
  const sample = parseSampleAisJson(st.sampleJson)
  const detected = sample.detected
  const previewCols = detected
    ? detected.columns
        .slice(0, 6)
        .map((c) => c.label)
        .join(' · ')
    : ''
  return (
    <div mix={discoverBox}>
      <TextAreaField
        id="add-orch-sample-json"
        label="Paste sample AIS reply JSON (optional)"
        rows={3}
        value={st.sampleJson}
        hint="Paste JSON output from Orchestrator Studio to detect the result path and columns."
        onChange={(value) => {
          st.sampleJson = value
          onRender()
        }}
      />
      {sample.error ? <p mix={sampleErrText}>{sample.error}</p> : null}
      {detected ? (
        <div mix={sampleDetectedBox}>
          <span mix={discoverLabel}>
            {isRowsetShape(detected)
              ? `Detected table rowset (${detected.rowCount} ${detected.rowCount === 1 ? 'row' : 'rows'}, ${detected.columns.length} columns)`
              : `Detected record object (${detected.columns.length} fields)`}
          </span>
          {detected.resultPath ? (
            <span mix={samplePathText}>{`Path: ${detected.resultPath}`}</span>
          ) : null}
          {previewCols ? <span mix={[muted, hintText]}>{previewCols}</span> : null}
          <SwitchField
            id="add-orch-autowire"
            label={
              isRowsetShape(detected)
                ? 'Auto-add a pre-wired Table block to this card'
                : 'Auto-add a pre-wired Facts block to this card'
            }
            checked={st.autoWireBlock}
            onChange={(checked) => {
              st.autoWireBlock = checked
              onRender()
            }}
          />
        </div>
      ) : null}
    </div>
  )
}

function renderOrchestrationManualFields(
  st: OrchModalFormState,
  canDiscover: boolean,
  onDiscover: () => void,
  onRender: () => void,
) {
  return (
    <>
      {renderDiscoverySection({
        supported: canDiscover,
        loading: st.discovering,
        error: st.discoverError,
        discovered: st.discovered,
        filterQuery: st.filterQuery,
        pickedName: st.orchName,
        onFilterChange: (value) => {
          st.filterQuery = value
          onRender()
        },
        onDiscover,
        onPick: (item) => {
          st.selectedDiscovered = item
          st.orchName = item.name
          st.orchLabel = labelFromName(item.name)
          st.inputFormat = item.inputFormat === 'Generic' ? 'generic' : 'inputs'
          st.declaredInputs = item.inputs.map((inp) => ({ name: inp.name, type: inp.type }))
          onRender()
        },
      })}
      <TextField
        id="add-orch-name"
        label="JD Edwards orchestration name"
        value={st.orchName}
        hint="For example ORCH_GET_ITEM_BALANCE."
        onChange={(value) => {
          st.orchName = value
          onRender()
        }}
      />
      <SelectField
        id="add-orch-mode"
        label="What this orchestration does"
        value={st.mode}
        options={[
          { value: 'query', label: 'Read-only lookup' },
          { value: 'mutation', label: 'Updates JD Edwards' },
        ]}
        onChange={(value) => {
          st.mode = value === 'mutation' ? 'mutation' : 'query'
          onRender()
        }}
      />
      {st.mode === 'mutation' ? (
        <TextField
          id="add-orch-confirm"
          label="Confirmation prompt"
          value={st.confirmMessage}
          hint="For example, “EnterpriseOne will update this record immediately.”"
          onChange={(value) => {
            st.confirmMessage = value
            onRender()
          }}
        />
      ) : null}
      <SelectField
        id="add-orch-format"
        label="Input format"
        value={st.inputFormat}
        options={[
          { value: 'inputs', label: 'Standard JD Edwards inputs' },
          { value: 'repeating', label: 'Header + repeating GridData rows' },
          { value: 'generic', label: 'Custom JSON object' },
        ]}
        onChange={(value) => {
          st.inputFormat = value === 'generic' || value === 'repeating' ? value : 'inputs'
          onRender()
        }}
      />
      <Advanced>
        <TextField
          id="add-orch-label"
          label="Display label (optional)"
          value={st.orchLabel}
          hint="For example Get item balance."
          onChange={(value) => {
            st.orchLabel = value
            onRender()
          }}
        />
        {renderSampleReplySection(st, onRender)}
      </Advanced>
    </>
  )
}

function createInitialOrchModalState(
  initialSourceKind: 'orchestration' | 'dataService' | 'formService' | undefined,
): OrchModalFormState {
  return {
    sourceKind: initialSourceKind ?? 'orchestration',
    orchName: '',
    orchLabel: '',
    dsLabel: '',
    fsLabel: '',
    mode: 'query',
    inputFormat: 'inputs',
    confirmMessage: '',
    declaredInputs: [],
    selectedDiscovered: undefined,
    generateTarget: 'android',
    sampleJson: '',
    autoWireBlock: true,
    dsTargetName: '',
    dsTargetType: 'table',
    dsReturnCols: '',
    dsMaxRows: '100',
    fsFormName: '',
    fsMaxRows: '100',
    fsVersion: 'ZJDE0001',
    fsAction: 'R',
    fsReturnCols: '',
    fsSubmitControl: '',
    fsSearch: '',
    fsFound: [],
    fsNote: undefined,
    dsPreview: [],
    discovering: false,
    discoverError: undefined,
    discovered: [],
    filterQuery: '',
  }
}

function buildBindingForModalState(
  st: OrchModalFormState,
  existingKeys: readonly string[],
  resultPath: string | undefined,
): { readonly key: string; readonly binding: OrchestrationBinding } | undefined {
  if (st.sourceKind === 'dataService') {
    return buildDataServiceBinding({
      targetName: st.dsTargetName,
      targetType: st.dsTargetType,
      label: st.dsLabel,
      returnControlIDs: st.dsReturnCols,
      maxPageSize: st.dsMaxRows,
      existingKeys,
    })
  }
  if (st.sourceKind === 'formService') {
    return buildFormServiceBinding({
      formName: st.fsFormName,
      version: st.fsVersion,
      action: st.fsAction,
      label: st.fsLabel,
      returnControlIDs: st.fsReturnCols,
      submitControlId: st.fsSubmitControl,
      maxPageSize: st.fsMaxRows,
      existingKeys,
    })
  }
  return buildOrchestrationBinding({
    orchName: st.orchName,
    label: st.orchLabel,
    mode: st.mode,
    inputFormat: st.inputFormat,
    confirmMessage: st.confirmMessage,
    resultPath,
    declaredInputs: st.declaredInputs,
    existingKeys,
  })
}

function addDisabledReason(st: OrchModalFormState): string | undefined {
  if (st.sourceKind === 'dataService') {
    return st.dsTargetName.trim() ? undefined : 'Enter the table or business view name.'
  }
  if (st.sourceKind === 'formService') {
    if (!st.fsFormName.trim()) {
      return 'Enter the form name.'
    }
    return submitControlError(st.fsAction, st.fsSubmitControl)
      ? 'Enter the OK button control ID.'
      : undefined
  }
  return st.orchName.trim() ? undefined : 'Enter the orchestration name.'
}

function modalMetaForSourceKind(st: OrchModalFormState): {
  readonly title: string
  readonly submitLabel: string
} {
  if (st.sourceKind === 'dataService') {
    return { title: 'Add a JDE table or view', submitLabel: 'Add table' }
  }
  if (st.sourceKind === 'formService') {
    const submitLabel = st.fsAction === 'R' ? 'Add form' : 'Add form (writes to JDE)'
    return { title: 'Add a JDE form', submitLabel }
  }
  return { title: 'Add a JDE orchestration', submitLabel: 'Add orchestration' }
}

function renderModalSourceFields(
  st: OrchModalFormState,
  canDiscover: boolean,
  metadataFacade: StudioJdeMetadataFacade,
  onDiscover: () => void,
  onRender: () => void,
) {
  if (st.sourceKind === 'dataService') {
    const preview = () => void previewColumns(st, metadataFacade, onRender)
    return renderDataServiceForm({
      preview: st.dsPreview,
      targetName: st.dsTargetName,
      targetType: st.dsTargetType,
      label: st.dsLabel,
      returnControlIDs: st.dsReturnCols,
      maxPageSize: st.dsMaxRows,
      metadataFacade,
      onApplyPreset: (preset) => {
        st.dsTargetName = preset.targetName
        st.dsTargetType = preset.targetType
        st.dsLabel = preset.label
        st.dsReturnCols = preset.returnControlIDs
        preview()
      },
      onPickCatalogObject: (entry) => {
        st.dsTargetName = entry.objectName
        st.dsTargetType = entry.kind === 'view' ? 'view' : 'table'
        st.dsLabel = `${entry.objectName} — ${entry.title}`
        st.dsReturnCols = entry.returnControlIDs ?? ''
        preview()
      },
      onTargetName: (v) => {
        st.dsTargetName = v
        onRender()
      },
      onTargetType: (v) => {
        st.dsTargetType = v
        onRender()
      },
      onLabel: (v) => {
        st.dsLabel = v
        onRender()
      },
      onReturnControlIDs: (v) => {
        st.dsReturnCols = v
        preview()
      },
      onMaxPageSize: (v) => {
        st.dsMaxRows = v
        onRender()
      },
    })
  }
  if (st.sourceKind === 'formService') {
    return renderFormServiceModalFields(st, metadataFacade, onRender)
  }
  return renderOrchestrationManualFields(st, canDiscover, onDiscover, onRender)
}

/** Modal to add a JDE Orchestration, Direct AIS Data Service table query, or Form Service binding to the active Stack. */
export function AddOrchestrationModal(handle: Handle<AddOrchestrationModalProps>) {
  const st = createInitialOrchModalState(handle.props.initialSourceKind)
  const onRender = () => requestRender(handle)

  async function runDiscover() {
    if (!handle.props.client.discover) {
      return
    }
    st.discovering = true
    st.discoverError = undefined
    st.filterQuery = ''
    onRender()
    try {
      st.discovered = await handle.props.client.discover()
    } catch (caught: unknown) {
      st.discoverError = caught instanceof Error ? caught.message : String(caught)
    } finally {
      st.discovering = false
      onRender()
    }
  }

  function submit() {
    const sample = st.sourceKind === 'orchestration' ? parseSampleAisJson(st.sampleJson) : {}
    const detected = sample.detected
    const built = buildBindingForModalState(st, handle.props.existingKeys, detected?.resultPath)
    if (built !== undefined) {
      handle.props.onAdd(
        built.key,
        built.binding,
        st.autoWireBlock && detected !== undefined ? detected : undefined,
      )
    }
  }

  function submitGenerateCard() {
    const cleanName = st.orchName.trim()
    if (cleanName === '' || !handle.props.onGenerateCard) {
      return
    }
    const orch: DiscoveredOrchestration =
      st.selectedDiscovered !== undefined && st.selectedDiscovered.name === cleanName
        ? st.selectedDiscovered
        : {
            name: cleanName,
            description: st.orchLabel.trim() || labelFromName(cleanName),
            inputFormat: st.inputFormat === 'generic' ? 'Generic' : 'JDE Standard',
            inputs: st.declaredInputs.map((inp) => ({
              name: inp.name,
              type: inp.type ?? 'String',
            })),
          }
    handle.props.onGenerateCard(orch, st.mode, st.generateTarget)
  }

  const fallbackFacade = createStudioJdeMetadataFacade({
    enterpriseOne: {
      user: { userId: 'STUDIO', environment: 'UNKNOWN', role: '*ALL' },
      client: handle.props.client,
    },
  })

  return () => {
    const { client, metadataFacade, onClose, onGenerateCard } = handle.props
    const activeFacade = metadataFacade ?? fallbackFacade
    const disabledReason = addDisabledReason(st)
    const meta = modalMetaForSourceKind(st)
    return (
      <ModalDialog
        title={meta.title}
        onCancel={onClose}
        footer={
          <>
            <span role="status" mix={[muted, hintText, footerReason]}>
              {disabledReason}
            </span>
            <Button size="sm" variant="secondary" onPress={onClose}>
              Cancel
            </Button>
            {st.sourceKind === 'orchestration' && onGenerateCard !== undefined ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={disabledReason !== undefined}
                onPress={submitGenerateCard}
              >
                Generate card
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="primary"
              disabled={disabledReason !== undefined}
              onPress={submit}
            >
              {meta.submitLabel}
            </Button>
          </>
        }
      >
        <div mix={formGrid}>
          <SelectField
            id="add-orch-source-kind"
            label="JD Edwards data source"
            value={st.sourceKind}
            options={[
              { value: 'orchestration', label: 'JDE Orchestration (read or update)' },
              {
                value: 'dataService',
                label: 'Table or business view (read-only)',
              },
              {
                value: 'formService',
                label: 'EnterpriseOne Form Service (read or update)',
              },
            ]}
            onChange={(v) => {
              st.sourceKind = v === 'dataService' || v === 'formService' ? v : 'orchestration'
              onRender()
            }}
          />
          {renderModalSourceFields(
            st,
            client.discover !== undefined,
            activeFacade,
            () => void runDiscover(),
            onRender,
          )}
        </div>
      </ModalDialog>
    )
  }
}

const footerReason = css({ flex: '1 1 120px' })
const advancedSection = css({
  borderTop: `1px solid ${color.border}`,
  '&[open] > summary svg': { transform: 'rotate(90deg)' },
})
const advancedSummary = css({
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
  listStyle: 'none',
  padding: '12px 0',
  fontSize: typeScale.sm,
  fontWeight: 600,
  '&::-webkit-details-marker': { display: 'none' },
  '& svg': { transition: 'transform 120ms ease' },
})
const formGrid = css({ display: 'grid', gap: '10px' })
const hintText = css({ margin: 0, fontSize: typeScale.xs, lineHeight: 1.4 })
const discoverBox = css({
  display: 'grid',
  gap: '8px',
  padding: '10px 12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
})
const discoverRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const discoverLabel = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.text })
const discoverList = css({
  display: 'grid',
  gap: '4px',
  maxHeight: '168px',
  overflowY: 'auto',
})
const discoverItemTop = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const discoverName = css({ fontSize: typeScale.xs, color: color.text })
const discoverInputBadge = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.brandHover,
  background: color.brandTint,
  padding: '1px 6px',
  borderRadius: '999px',
  flexShrink: 0,
})
const sampleDetectedBox = css({
  display: 'grid',
  gap: '6px',
  padding: '8px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const samplePathText = css({
  fontSize: typeScale.xs,
  fontFamily: font.mono,
  color: color.brandHover,
  wordBreak: 'break-all',
})
const sampleErrText = css({
  margin: 0,
  fontSize: typeScale.xs,
  color: color.dangerText,
})
