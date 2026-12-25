import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  DISCOVER_SERVICE,
  fetchJargonLabels,
  type DiscoveredOrchestration,
  type OrchestrationClient,
} from '@tamesystems/rondo-host'
import {
  applyGeneratedCardToSpec,
  buildMasterDetailStackFromReply,
  buildOrchestrationPayload,
  buildSpreadsheetUploadStack,
  createStarterStack,
  detectReplyShape,
  generateCardFromOrchestration,
  parseSpreadsheetFile,
  toReadOnlyClient,
  type OrchestrationMode,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  card,
  color,
  elevation,
  Icon,
  muted,
  requestRender,
  Section,
  SelectField,
  StatusBadge,
  TextAreaField,
  TextField,
  twoColumns,
  typeScale,
  density,
} from '@tamesystems/rondo-ui'

import { TemplateMiniPreview, templateMiniTrigger } from './TemplateMiniPreview.tsx'
import { STACK_TEMPLATES } from './templates.ts'

export interface DiscoverPanelProps {
  readonly client: OrchestrationClient
  readonly existingIds?: readonly string[] | undefined
  /** True on a live AIS connection (not the offline sandbox): the launcher opens on JDE data. */
  readonly liveAis?: boolean | undefined
  readonly onCreateStack: (spec: StackSpec) => void
}

function parseInputList(raw: string): { name: string; type: string }[] {
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((name) => ({ name, type: 'String' }))
}

function filterOrchestrations(
  items: readonly DiscoveredOrchestration[],
  query: string,
): readonly DiscoveredOrchestration[] {
  const clean = query.trim().toLowerCase()
  if (clean === '') {
    return items
  }
  return items.filter(
    (item) =>
      item.name.toLowerCase().includes(clean) || item.description.toLowerCase().includes(clean),
  )
}

interface DiscoveredBadge {
  readonly key: string
  readonly tone: 'neutral' | 'info' | 'warning'
  readonly icon: 'info' | 'alert'
  readonly label: string
}

function collectDiscoveredFlagBadges(orch: DiscoveredOrchestration): DiscoveredBadge[] {
  const badges: DiscoveredBadge[] = []
  if (orch.containsContinueOnError === true) {
    badges.push({ key: 'coe', tone: 'warning', icon: 'alert', label: 'Continue on Error' })
  }
  if (orch.fileInputs === true) {
    const label = orch.fileInputsRequired === true ? 'File required' : 'File input'
    badges.push({ key: 'file-in', tone: 'info', icon: 'info', label })
  }
  if (orch.fileOutputs === true) {
    badges.push({ key: 'file-out', tone: 'info', icon: 'info', label: 'File output' })
  }
  return badges
}

function collectDiscoveredBadges(orch: DiscoveredOrchestration): DiscoveredBadge[] {
  const badges: DiscoveredBadge[] = []
  if (orch.udoGroup) {
    badges.push({ key: 'group', tone: 'neutral', icon: 'info', label: orch.udoGroup })
  }
  if (orch.inputFormat) {
    badges.push({ key: 'fmt', tone: 'neutral', icon: 'info', label: orch.inputFormat })
  }
  const requiredCount = orch.inputs.filter((inp) => inp.required === true).length
  const inputNoun = orch.inputs.length === 1 ? 'input' : 'inputs'
  const reqSuffix = requiredCount > 0 ? ` (${requiredCount} req)` : ''
  badges.push({
    key: 'inputs',
    tone: 'info',
    icon: 'info',
    label: `${orch.inputs.length} ${inputNoun}${reqSuffix}`,
  })
  const outputCount = orch.outputs?.length ?? 0
  if (outputCount > 0) {
    const outNoun = outputCount === 1 ? 'output' : 'outputs'
    badges.push({
      key: 'outputs',
      tone: 'neutral',
      icon: 'info',
      label: `${outputCount} ${outNoun}`,
    })
  }
  return [...badges, ...collectDiscoveredFlagBadges(orch)]
}

function renderDiscoveredBadges(orch: DiscoveredOrchestration): RemixNode {
  return collectDiscoveredBadges(orch).map((badge) => (
    <StatusBadge key={badge.key} tone={badge.tone} icon={badge.icon} label={badge.label} />
  ))
}

async function buildGeneratedHandheldStack(
  client: OrchestrationClient,
  orch: DiscoveredOrchestration,
): Promise<StackSpec> {
  let jargonLabels: Record<string, string> | undefined
  if (client.callAISService !== undefined && orch.inputs.length > 0) {
    try {
      jargonLabels = await fetchJargonLabels(
        client,
        orch.inputs.map((inp) => inp.name),
      )
    } catch {
      // Optional Jargon enrichment; fall back cleanly to humanized names.
    }
  }
  const generated = generateCardFromOrchestration({
    orchestration: orch,
    target: 'android',
    jargonLabels,
  })
  const base = createStarterStack(orch, { mode: generated.binding.mode })
  const applied = applyGeneratedCardToSpec(
    {
      ...base,
      meta: { ...base.meta, targets: ['e1', 'android'] },
      cards: [],
      orchestrations: {},
      initialState: {},
    },
    generated,
  )
  return { ...applied, initialCard: generated.card.id }
}

function renderDiscoveredList(
  items: readonly DiscoveredOrchestration[],
  onCreateStack: (spec: StackSpec) => void,
  onGenerateHandheld: (orch: DiscoveredOrchestration) => void,
): RemixNode {
  if (items.length === 0) {
    return null
  }
  return (
    <ul mix={listStyle}>
      {items.map((orch) => (
        <li key={orch.name} mix={[card, listItem]}>
          <div mix={itemBody}>
            <div mix={itemHeader}>
              <strong mix={itemName}>{orch.name}</strong>
              {renderDiscoveredBadges(orch)}
            </div>
            {orch.description ? <p mix={[muted, itemDesc]}>{orch.description}</p> : null}
          </div>
          <div mix={itemActions}>
            <Button size="sm" variant="secondary" onPress={() => onGenerateHandheld(orch)}>
              <Icon name="sparkles" size={13} />
              Generate Card
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => onCreateStack(createStarterStack(orch, { mode: 'query' }))}
            >
              Read-only lookup
            </Button>
            <Button
              size="sm"
              variant="primary"
              onPress={() => onCreateStack(createStarterStack(orch, { mode: 'mutation' }))}
            >
              Update action
            </Button>
          </div>
        </li>
      ))}
    </ul>
  )
}

function ManualBuilderSection(
  handle: Handle<{ readonly onCreateStack: (spec: StackSpec) => void }>,
) {
  let manualName = ''
  let manualTitle = ''
  let manualMode: OrchestrationMode = 'mutation'
  let manualInputs = ''
  let manualError: string | undefined

  function createManual() {
    const cleanName = manualName.trim()
    if (cleanName === '') {
      manualError = 'Enter an EnterpriseOne orchestration name before creating an app.'
      requestRender(handle)
      return
    }
    manualError = undefined
    const spec = createStarterStack(
      {
        name: cleanName,
        description: '',
        inputFormat: 'JDE Standard',
        inputs: parseInputList(manualInputs),
      },
      { mode: manualMode, title: manualTitle.trim() || undefined },
    )
    handle.props.onCreateStack(spec)
  }

  return () => (
    <details mix={[card, manualDisclosure]}>
      <summary mix={manualSummary}>Connect an orchestration by name</summary>
      <div mix={cappedFormBox}>
        <div mix={twoColumns}>
          <TextField
            id="manual-orch-name"
            label="Orchestration name"
            value={manualName}
            placeholder="ORCH_MY_SERVICE"
            error={manualError}
            onChange={(value) => {
              manualName = value
              manualError = undefined
              requestRender(handle)
            }}
          />
          <TextField
            id="manual-orch-title"
            label="App title (optional)"
            value={manualTitle}
            placeholder="Release Sales Order Hold"
            onChange={(value) => {
              manualTitle = value
              requestRender(handle)
            }}
          />
          <SelectField
            id="manual-orch-mode"
            label="What this orchestration does"
            value={manualMode}
            options={[
              { value: 'mutation', label: 'Updates JD Edwards (asks operator to confirm)' },
              { value: 'query', label: 'Read-only lookup' },
            ]}
            onChange={(value) => {
              manualMode = value === 'query' ? 'query' : 'mutation'
              requestRender(handle)
            }}
          />
          <TextField
            id="manual-orch-inputs"
            label="Input names (comma-separated, optional)"
            value={manualInputs}
            placeholder="Order_Number, Branch_Plant"
            onChange={(value) => {
              manualInputs = value
              requestRender(handle)
            }}
          />
        </div>
        <div mix={buttonRow}>
          <Button variant="primary" disabled={manualName.trim() === ''} onPress={createManual}>
            Build starter app
          </Button>
          {manualName.trim() === '' ? (
            <span mix={[muted, inlineHint]}>Enter an orchestration name to enable.</span>
          ) : null}
        </div>
      </div>
    </details>
  )
}

function OptionalDiscoverSection(handle: Handle<DiscoverPanelProps>) {
  let discovered: DiscoveredOrchestration[] = []
  let filterText = ''
  let busy = false
  let error: string | undefined
  let ran = false

  async function runDiscover() {
    if (handle.props.client.discover === undefined) {
      return
    }
    busy = true
    error = undefined
    requestRender(handle)
    try {
      discovered = await handle.props.client.discover()
      ran = true
    } catch (caught: unknown) {
      error = caught instanceof Error ? caught.message : String(caught)
    } finally {
      busy = false
      requestRender(handle)
    }
  }

  return () => {
    const canDiscover = handle.props.client.discover !== undefined
    const visible = filterOrchestrations(discovered, filterText)
    return (
      <Section
        state="current"
        title="Browse EnterpriseOne orchestrations"
        description="Search your connected EnterpriseOne server for available orchestrations and build a starter screen in one click."
      >
        {!canDiscover ? (
          <Banner
            tone="info"
            headline="AIS discovery is not exposed in this environment"
            guidance={`This host did not provide callAISService for ${DISCOVER_SERVICE}. Use the manual builder below or edit the app JSON directly.`}
          />
        ) : (
          <div mix={panelGrid}>
            <div mix={discoverBar}>
              <Button variant="secondary" disabled={busy} onPress={() => void runDiscover()}>
                <Icon name="search" size={14} />
                {busy ? 'Loading orchestrations…' : 'Browse EnterpriseOne Orchestrations'}
              </Button>
              {discovered.length > 0 ? (
                <div mix={css({ flex: '1 1 220px' })}>
                  <TextField
                    id="discover-filter"
                    label="Filter discovered orchestrations"
                    value={filterText}
                    placeholder="Type a name or keyword"
                    onChange={(value) => {
                      filterText = value
                      requestRender(handle)
                    }}
                  />
                </div>
              ) : null}
            </div>
            {error ? (
              <Banner tone="warning" headline="Could not read discovery list" guidance={error} />
            ) : null}
            {ran && visible.length === 0 ? (
              <p mix={[muted, introCopy]}>No discovered orchestrations match this filter.</p>
            ) : null}
            {renderDiscoveredList(visible, handle.props.onCreateStack, (orch) => {
              void buildGeneratedHandheldStack(handle.props.client, orch).then((spec) =>
                handle.props.onCreateStack(spec),
              )
            })}
          </div>
        )}
      </Section>
    )
  }
}

type CreateLauncherTab = 'templates' | 'jde' | 'file'
type TemplateTargetFilter = 'all' | 'e1' | 'handheld' | 'ignition'

function templateTargetBucket(tpl: (typeof STACK_TEMPLATES)[number]): TemplateTargetFilter {
  if (
    tpl.category === 'Handheld' ||
    tpl.id.startsWith('handheld-') ||
    tpl.id === 'ba-cam-equipment-inspection' ||
    tpl.id === 'ba-rfid-ship-confirm'
  ) {
    return 'handheld'
  }
  if (
    tpl.category === 'Ignition HMI' ||
    tpl.id.startsWith('ignition-') ||
    tpl.id === 'ba-checkweigher-spc-monitor'
  ) {
    return 'ignition'
  }
  return 'e1'
}

function templateTargetLabel(bucket: TemplateTargetFilter): string {
  if (bucket === 'handheld') {
    return 'Handheld + E1'
  }
  if (bucket === 'ignition') {
    return 'Ignition HMI'
  }
  return 'Classic Page'
}

function filterTemplates(
  query: string,
  targetFilter: TemplateTargetFilter,
  categoryFilter: string,
): readonly (typeof STACK_TEMPLATES)[number][] {
  const needle = query.trim().toLowerCase()
  return STACK_TEMPLATES.filter((tpl) => {
    if (targetFilter !== 'all' && templateTargetBucket(tpl) !== targetFilter) {
      return false
    }
    if (categoryFilter !== 'all' && tpl.category !== categoryFilter) {
      return false
    }
    if (needle === '') {
      return true
    }
    return (
      tpl.title.toLowerCase().includes(needle) ||
      tpl.description.toLowerCase().includes(needle) ||
      tpl.category.toLowerCase().includes(needle)
    )
  })
}

const TARGET_PILLS: readonly (readonly [TemplateTargetFilter, string])[] = [
  ['all', 'All targets'],
  ['e1', 'Classic Page'],
  ['handheld', 'Handheld'],
  ['ignition', 'Ignition HMI'],
]

function TemplatesGallerySection(
  handle: Handle<{
    readonly existingIds: readonly string[]
    readonly onCreateStack: (spec: StackSpec) => void
  }>,
) {
  let query = ''
  let targetFilter: TemplateTargetFilter = 'all'
  let categoryFilter = 'all'
  const TARGET_DUP_CATEGORIES = new Set(['Handheld', 'Ignition HMI'])
  const categories = [
    'all',
    ...new Set(STACK_TEMPLATES.map((t) => t.category).filter((c) => !TARGET_DUP_CATEGORIES.has(c))),
  ]

  return () => {
    const idSet = new Set(handle.props.existingIds)
    const visible = filterTemplates(query, targetFilter, categoryFilter)
    return (
      <div mix={panelGrid}>
        <div mix={galleryFilterBar}>
          <div mix={gallerySearchWrap}>
            <TextField
              id="template-gallery-search"
              label="Search templates"
              value={query}
              placeholder="Search by workflow, JDE app, or table (e.g. P4108, AP, handheld)…"
              onChange={(val) => {
                query = val
                requestRender(handle)
              }}
            />
          </div>
          <div mix={galleryPillGroup} role="group" aria-label="Filter templates by target">
            <span mix={galleryPillLabel}>Target</span>
            {TARGET_PILLS.map(([bucket, label]) => (
              <button
                key={bucket}
                type="button"
                aria-pressed={targetFilter === bucket}
                mix={[
                  galleryPill,
                  targetFilter === bucket ? galleryPillActive : undefined,
                  on('click', () => {
                    targetFilter = bucket
                    requestRender(handle)
                  }),
                ]}
              >
                {label}
              </button>
            ))}
          </div>
          <div mix={galleryPillGroup} role="group" aria-label="Filter templates by type">
            <span mix={galleryPillLabel}>Type</span>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                aria-pressed={categoryFilter === cat}
                mix={[
                  galleryPill,
                  categoryFilter === cat ? galleryPillActive : undefined,
                  on('click', () => {
                    categoryFilter = cat
                    requestRender(handle)
                  }),
                ]}
              >
                {cat === 'all' ? `All (${STACK_TEMPLATES.length})` : cat}
              </button>
            ))}
          </div>
        </div>
        {visible.length === 0 ? (
          <Banner
            tone="neutral"
            headline="No templates match your search"
            guidance="Clear the search term or switch target filters to browse all starter templates."
          />
        ) : (
          <div mix={templateGrid}>
            {visible.map((tpl) => {
              const bucket = templateTargetBucket(tpl)
              return (
                <button
                  key={tpl.id}
                  type="button"
                  mix={[
                    templateCard,
                    templateMiniTrigger,
                    on('click', () => handle.props.onCreateStack(tpl.build(idSet))),
                  ]}
                >
                  <TemplateMiniPreview templateId={tpl.id} />
                  <div mix={templateTopRow}>
                    <span mix={templateTitleGroup}>
                      <span mix={templateIconWrap}>
                        <Icon name={tpl.icon} size={14} color={color.brand} />
                      </span>
                      <strong mix={templateTitle}>{tpl.title}</strong>
                    </span>
                  </div>
                  <div mix={templateMetaPills}>
                    <span mix={templateCatPill}>{templateTargetLabel(bucket)}</span>
                    {tpl.category !== templateTargetLabel(bucket) &&
                    !TARGET_DUP_CATEGORIES.has(tpl.category) ? (
                      <span mix={templateCatPill}>{tpl.category}</span>
                    ) : null}
                  </div>
                  <span mix={[muted, templateDesc]}>{tpl.description}</span>
                  <span mix={templateActionCue}>Use template →</span>
                </button>
              )
            })}
          </div>
        )}
      </div>
    )
  }
}

function LiveCallMasterDetailSection(handle: Handle<DiscoverPanelProps>) {
  let title = ''
  let lookupName = 'DEMO_ORCH_HELD_ORDERS_GET'
  let lookupInputs = 'Branch_Plant, Hold_Code'
  let mutationName = 'DEMO_ORCH_RELEASE_HOLD'
  let mutationInputs = 'Order_Number, Order_Type, Release_Reason'
  let sampleJson = ''
  let busy = false
  let error: string | undefined

  function buildFromReplyPayload(reply: unknown) {
    const shape = detectReplyShape(reply)
    if (shape.columns.length === 0) {
      error =
        'No tabular columns or record fields were detected in that reply. Check the orchestration name or paste a JSON reply.'
      return
    }
    const spec = buildMasterDetailStackFromReply({
      title: title.trim() || undefined,
      lookupName: lookupName.trim(),
      lookupInputs: parseInputList(lookupInputs),
      replyShape: shape,
      mutationName: mutationName.trim() || undefined,
      mutationInputs: parseInputList(mutationInputs),
    })
    error = undefined
    handle.props.onCreateStack(spec)
  }

  async function runLiveAndBuild() {
    const cleanLookup = lookupName.trim()
    if (cleanLookup === '') {
      error = 'Enter a read-only lookup orchestration name first.'
      requestRender(handle)
      return
    }
    if (sampleJson.trim() !== '') {
      try {
        buildFromReplyPayload(JSON.parse(sampleJson))
      } catch {
        error = 'Sample reply is not valid JSON.'
      }
      requestRender(handle)
      return
    }
    busy = true
    error = undefined
    requestRender(handle)
    try {
      const payload = buildOrchestrationPayload(
        { name: cleanLookup, label: cleanLookup, mode: 'query', inputFormat: 'inputs' },
        Object.fromEntries(parseInputList(lookupInputs).map((inp) => [inp.name, ''])),
      )
      const ro = toReadOnlyClient(handle.props.client)
      buildFromReplyPayload(await ro.invokeReadOrchestration(cleanLookup, payload))
    } catch (caught: unknown) {
      error = caught instanceof Error ? caught.message : String(caught)
    } finally {
      busy = false
      requestRender(handle)
    }
  }

  return () => (
    <Section
      state="current"
      title="1-click Master-Detail app from a live JDE call"
      description="Run a read-only orchestration once (or paste a sample AIS JSON reply) to auto-build a complete 2-card search, KPI, table, detail drawer, and confirmation-guarded action app."
    >
      <div mix={twoColumns}>
        <TextField
          id="wizard-lookup-orch"
          label="Read-only lookup orchestration"
          value={lookupName}
          placeholder="DEMO_ORCH_HELD_ORDERS_GET"
          onChange={(v) => {
            lookupName = v
            error = undefined
            requestRender(handle)
          }}
        />
        <TextField
          id="wizard-lookup-inputs"
          label="Search inputs (comma-separated)"
          value={lookupInputs}
          placeholder="Branch_Plant, Hold_Code"
          onChange={(v) => {
            lookupInputs = v
            requestRender(handle)
          }}
        />
        <TextField
          id="wizard-mutation-orch"
          label="Optional action / update orchestration"
          value={mutationName}
          placeholder="DEMO_ORCH_RELEASE_HOLD (leave blank for read-only)"
          onChange={(v) => {
            mutationName = v
            requestRender(handle)
          }}
        />
        <TextField
          id="wizard-mutation-inputs"
          label="Action inputs (auto-maps matching row fields)"
          value={mutationInputs}
          placeholder="Order_Number, Release_Reason"
          onChange={(v) => {
            mutationInputs = v
            requestRender(handle)
          }}
        />
        <TextField
          id="wizard-app-title"
          label="App title (optional)"
          value={title}
          placeholder="Auto-named from lookup orchestration"
          onChange={(v) => {
            title = v
            requestRender(handle)
          }}
        />
      </div>
      <TextAreaField
        id="wizard-sample-json"
        label="Or paste sample AIS JSON reply (optional — skips live call)"
        value={sampleJson}
        rows={2}
        placeholder='{"rowset": [{"F4201_DOCO": "880412", "F4201_OTOT": 14850}]}'
        onChange={(v) => {
          sampleJson = v
          error = undefined
          requestRender(handle)
        }}
      />
      {error ? (
        <Banner tone="danger" headline="Could not build Master-Detail app" guidance={error} />
      ) : null}
      <div mix={buttonRow}>
        <Button
          variant="primary"
          disabled={busy}
          loading={busy}
          onPress={() => void runLiveAndBuild()}
        >
          <Icon name="sparkles" size={14} />
          {busy ? 'Testing JDE call & generating…' : 'Test live call & build 2-card app'}
        </Button>
      </div>
    </Section>
  )
}

interface LiveTableStarter {
  readonly table: string
  readonly title: string
  readonly subtitle: string
  readonly filterField: string
  readonly filterLabel: string
  readonly filterDefault: string
  readonly returnControlIDs: string
  readonly columns: readonly {
    readonly key: string
    readonly label: string
    readonly format?: 'currency' | 'number' | 'jdeJulian' | undefined
    readonly summary?: 'sum' | undefined
  }[]
}

const LIVE_JDE_TABLE_STARTERS: readonly LiveTableStarter[] = [
  {
    table: 'F4108',
    title: 'Lot Master Expirations (F4108)',
    subtitle:
      'Live read-only browse of lot expiration dates, status holds, and Branch/Plant stock.',
    filterField: 'MCU',
    filterLabel: 'Branch / Plant',
    filterDefault: '',
    returnControlIDs: 'F4108.MCU|F4108.LOTN|F4108.ITM|F4108.LOTS|F4108.MMEJ|F4108.UPMJ',
    columns: [
      { key: 'F4108_MCU', label: 'Branch' },
      { key: 'F4108_LOTN', label: 'Lot #' },
      { key: 'F4108_ITM', label: 'Item' },
      { key: 'F4108_LOTS', label: 'Lot Status' },
      { key: 'F4108_MMEJ', label: 'Expiration', format: 'jdeJulian' },
      { key: 'F4108_UPMJ', label: 'Updated', format: 'jdeJulian' },
    ],
  },
  {
    table: 'F4201',
    title: 'Sales Order Inquiry (F4201)',
    subtitle: 'Live read-only browse of open sales orders with Branch/Plant filter & order totals.',
    filterField: 'MCU',
    filterLabel: 'Branch / Plant',
    filterDefault: '',
    returnControlIDs: 'F4201.DOCO|F4201.DCTO|F4201.AN8|F4201.MCU|F4201.HOLD|F4201.OTOT|F4201.CRCD',
    columns: [
      { key: 'F4201_DOCO', label: 'Order' },
      { key: 'F4201_DCTO', label: 'Type' },
      { key: 'F4201_AN8', label: 'Customer' },
      { key: 'F4201_MCU', label: 'Branch' },
      { key: 'F4201_HOLD', label: 'Hold' },
      { key: 'F4201_OTOT', label: 'Order Total', format: 'currency', summary: 'sum' },
    ],
  },
  {
    table: 'F41021',
    title: 'Item Location Balances (F41021)',
    subtitle: 'Live warehouse stock & commitments by Branch/Plant, location, and lot.',
    filterField: 'MCU',
    filterLabel: 'Branch / Plant',
    filterDefault: '',
    returnControlIDs: 'F41021.ITM|F41021.MCU|F41021.LOCN|F41021.LOTN|F41021.PQOH|F41021.PCOM',
    columns: [
      { key: 'F41021_ITM', label: 'Item' },
      { key: 'F41021_MCU', label: 'Branch' },
      { key: 'F41021_LOCN', label: 'Location' },
      { key: 'F41021_LOTN', label: 'Lot' },
      { key: 'F41021_PQOH', label: 'On Hand', format: 'number', summary: 'sum' },
      { key: 'F41021_PCOM', label: 'Committed', format: 'number', summary: 'sum' },
    ],
  },
  {
    table: 'F03B11',
    title: 'Customer A/R Ledger (F03B11)',
    subtitle: 'Live open receivables, invoice amounts, and multi-currency balances.',
    filterField: 'AN8',
    filterLabel: 'Customer (AN8)',
    filterDefault: '',
    returnControlIDs: 'F03B11.AN8|F03B11.DOC|F03B11.DCT|F03B11.AG|F03B11.AAP|F03B11.CRCD',
    columns: [
      { key: 'F03B11_AN8', label: 'Customer' },
      { key: 'F03B11_DOC', label: 'Document' },
      { key: 'F03B11_DCT', label: 'Type' },
      { key: 'F03B11_AG', label: 'Gross Amount', format: 'currency', summary: 'sum' },
      { key: 'F03B11_AAP', label: 'Open Amount', format: 'currency', summary: 'sum' },
      { key: 'F03B11_CRCD', label: 'Currency' },
    ],
  },
  {
    table: 'F0411',
    title: 'Accounts Payable Ledger (F0411)',
    subtitle: 'Live supplier vouchers, open payables, invoice references, and payment status.',
    filterField: 'AN8',
    filterLabel: 'Supplier (AN8)',
    filterDefault: '',
    returnControlIDs: 'F0411.AN8|F0411.DOC|F0411.VINV|F0411.AG|F0411.AAP|F0411.CRCD|F0411.PST',
    columns: [
      { key: 'F0411_AN8', label: 'Supplier' },
      { key: 'F0411_DOC', label: 'Voucher' },
      { key: 'F0411_VINV', label: 'Supplier Invoice' },
      { key: 'F0411_AG', label: 'Gross Amount', format: 'currency', summary: 'sum' },
      { key: 'F0411_AAP', label: 'Open Amount', format: 'currency', summary: 'sum' },
      { key: 'F0411_PST', label: 'Pay Status' },
    ],
  },
  {
    table: 'F4311',
    title: 'Purchase Order Detail (F4311)',
    subtitle: 'Live open PO lines, ordered quantities, extended costs, and buyer branches.',
    filterField: 'MCU',
    filterLabel: 'Branch / Plant',
    filterDefault: '',
    returnControlIDs: 'F4311.DOCO|F4311.DCTO|F4311.AN8|F4311.LITM|F4311.UORG|F4311.AEXP',
    columns: [
      { key: 'F4311_DOCO', label: 'PO Number' },
      { key: 'F4311_DCTO', label: 'Type' },
      { key: 'F4311_AN8', label: 'Supplier' },
      { key: 'F4311_LITM', label: 'Item' },
      { key: 'F4311_UORG', label: 'Qty Ordered', format: 'number', summary: 'sum' },
      { key: 'F4311_AEXP', label: 'Extended Cost', format: 'currency', summary: 'sum' },
    ],
  },
]

function buildLiveTableBrowseCard(
  starter: LiveTableStarter,
  bindingKey: string,
): StackSpec['cards'][number] {
  const sumCol = starter.columns.find((c) => c.summary === 'sum')
  return {
    id: 'browse',
    title: `Browse ${starter.table}`,
    description: `Filter ${starter.table} records and click any row to inspect full details.`,
    onEnter: [
      {
        type: 'callOrchestration',
        binding: bindingKey,
        inputs: { filterValue: { $state: 'filterValue' } },
        targetStateKey: 'rows',
      },
    ],
    blocks: [
      {
        kind: 'section',
        id: 'sec-filter',
        title: `Filter ${starter.table}`,
        step: 1,
        blocks: [
          {
            kind: 'form',
            id: 'filter-form',
            columns: 2,
            fields: [
              {
                id: 'f-filter',
                kind: 'text',
                label: starter.filterLabel,
                stateKey: 'filterValue',
                placeholder: starter.filterDefault || 'Leave blank for all rows',
              },
            ],
            actions: [
              {
                id: 'btn-query',
                label: `Load ${starter.table}`,
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: bindingKey,
                    inputs: { filterValue: { $state: 'filterValue' } },
                    targetStateKey: 'rows',
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        kind: 'metrics',
        id: 'kpi-summary',
        items: [
          {
            id: 'm-rows',
            label: 'Matching records',
            rowsPath: 'rows',
            aggregate: 'count',
            format: 'number',
          },
          ...(sumCol
            ? [
                {
                  id: 'm-total',
                  label: /total/i.test(sumCol.label) ? sumCol.label : `Total ${sumCol.label}`,
                  rowsPath: 'rows',
                  aggregate: 'sum' as const,
                  fieldKey: sumCol.key,
                  format: sumCol.format ?? ('number' as const),
                },
              ]
            : []),
        ],
      },
      {
        kind: 'section',
        id: 'sec-results',
        title: `${starter.table} records`,
        step: 2,
        blocks: [
          {
            kind: 'table',
            id: 'results-table',
            title: starter.title,
            rowsPath: 'rows',
            qbeRow: true,
            columns: starter.columns.map((c) => ({ ...c })),
            selectStateKey: 'selectedRow',
            rowActionLabel: 'Inspect',
            rowActions: [{ type: 'navigate', cardId: 'detail', presentation: 'drawer' }],
          },
        ],
      },
    ],
  }
}

function buildLiveDataServiceStack(
  starter: LiveTableStarter,
  existingIds: readonly string[],
): StackSpec {
  const taken = new Set(existingIds)
  const baseId = `jde-${starter.table.toLowerCase()}-inquiry`
  let id = baseId
  let n = 2
  while (taken.has(id)) {
    id = `${baseId}-${n}`
    n += 1
  }
  const bindingKey = `browse${starter.table}`
  return {
    version: 1,
    meta: {
      id,
      title: starter.title,
      subtitle: `Direct AIS Data Service · ${starter.table}`,
      description: starter.subtitle,
      printable: true,
    },
    orchestrations: {
      [bindingKey]: {
        name: `DATASERVICE_${starter.table}`,
        label: `Browse ${starter.table}`,
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: `fs_DATABROWSE_${starter.table}.data.gridData.rowset`,
        dataService: {
          targetName: starter.table,
          targetType: 'table',
          maxPageSize: 100,
          returnControlIDs: starter.returnControlIDs,
          queryConditions: [
            {
              field: starter.filterField,
              operator: 'EQUAL',
              valueInput: 'filterValue',
              ...(starter.filterDefault ? { defaultValue: starter.filterDefault } : {}),
            },
          ],
        },
      },
    },
    initialState: { filterValue: starter.filterDefault, rows: [], selectedRow: undefined },
    initialCard: 'browse',
    cards: [
      buildLiveTableBrowseCard(starter, bindingKey),
      {
        id: 'detail',
        title: `${starter.table} Detail`,
        description: 'Selected JD Edwards record details.',
        blocks: [
          {
            kind: 'facts',
            id: 'detail-facts',
            title: 'Selected record',
            items: starter.columns.map((c) => ({
              label: c.label,
              value: { $state: `selectedRow.${c.key}` },
              format: c.format,
            })),
          },
        ],
      },
    ],
  }
}

function renderLiveJdeTablesSection(
  existingIds: readonly string[],
  onCreateStack: (spec: StackSpec) => void,
): RemixNode {
  return (
    <Section
      state="current"
      title="Start from a live JD Edwards table"
      description="Create an immediately runnable read-only app queried directly from EnterpriseOne tables — no orchestration required."
    >
      <div mix={liveTableGrid}>
        {LIVE_JDE_TABLE_STARTERS.map((starter) => {
          const cleanTitle = starter.title.replace(` (${starter.table})`, '')
          return (
            <button
              key={starter.table}
              type="button"
              mix={[
                liveTableCard,
                on('click', () => onCreateStack(buildLiveDataServiceStack(starter, existingIds))),
              ]}
            >
              <div mix={liveTableTop}>
                <Icon name="database" size={14} color={color.brand} />
                <StatusBadge tone="info" icon="info" label={starter.table} />
              </div>
              <strong mix={liveTableTitle}>{cleanTitle}</strong>
              <span mix={[muted, liveTableDesc]}>{starter.subtitle}</span>
              <span mix={templateActionCue}>Create app →</span>
            </button>
          )
        })}
      </div>
    </Section>
  )
}

function SpreadsheetStarterSection(
  handle: Handle<{ readonly onCreateStack: (spec: StackSpec) => void }>,
) {
  let mutationName = ''
  let error: string | undefined
  let parsing = false
  let dragActive = false

  function handleSpreadsheetFile(file: File | undefined) {
    if (!file) {
      return
    }
    parsing = true
    error = undefined
    requestRender(handle)
    void parseSpreadsheetFile(file, { maxRows: 500 }).then((res) => {
      parsing = false
      if (!res.ok) {
        error = res.error
        requestRender(handle)
        return
      }
      const spec = buildSpreadsheetUploadStack({
        filename: res.data.filename,
        headers: res.data.headers,
        sampleRows: res.data.rows,
        mutationName: mutationName.trim() || undefined,
      })
      handle.props.onCreateStack(spec)
    })
  }

  function openSpreadsheetPicker() {
    if (parsing) {
      return
    }
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = '.csv,.xlsx,.xls,text/csv'
    picker.addEventListener('change', () => {
      handleSpreadsheetFile(picker.files?.[0])
    })
    picker.click()
  }

  function useSampleSpreadsheet() {
    const spec = buildSpreadsheetUploadStack({
      filename: 'sample-journal-entries.csv',
      headers: ['Branch_Plant', 'Account_Number', 'Amount', 'Explanation'],
      sampleRows: [
        {
          Branch_Plant: 'M30',
          Account_Number: '30.5010',
          Amount: '1250.00',
          Explanation: 'Freight accrual',
        },
        {
          Branch_Plant: 'S30',
          Account_Number: '30.5020',
          Amount: '480.50',
          Explanation: 'Warehouse supplies',
        },
      ],
      mutationName: mutationName.trim() || undefined,
    })
    handle.props.onCreateStack(spec)
  }

  return () => (
    <Section
      state="current"
      title="Build a bulk upload app from any CSV or Excel file"
      description="Drop an existing spreadsheet to auto-generate an upload screen, inline validation grid, clipboard paste, and crash-safe batch submission."
    >
      <div mix={excelFormWrap}>
        <div
          mix={[
            dropZoneBox,
            dragActive ? dropZoneActive : undefined,
            on('dragover', (ev) => {
              ev.preventDefault()
              if (!dragActive) {
                dragActive = true
                requestRender(handle)
              }
            }),
            on('dragleave', () => {
              if (dragActive) {
                dragActive = false
                requestRender(handle)
              }
            }),
            on('drop', (ev) => {
              ev.preventDefault()
              dragActive = false
              handleSpreadsheetFile(ev.dataTransfer?.files?.[0])
            }),
          ]}
        >
          <span mix={dropZoneIconWrap} aria-hidden="true">
            <Icon name="upload" size={22} color={color.brand} />
          </span>
          <strong mix={dropZoneTitle}>Drop a .xlsx or .csv spreadsheet here</strong>
          <span mix={[muted, inlineHint]}>
            Columns from row 1 become your editable upload grid (up to 500 preview rows).
          </span>
          <div mix={dropZoneActions}>
            <Button
              variant="primary"
              disabled={parsing}
              loading={parsing}
              onPress={openSpreadsheetPicker}
            >
              <Icon name="upload" size={14} />
              {parsing ? 'Reading workbook…' : 'Choose .xlsx or .csv file'}
            </Button>
            <Button variant="ghost" disabled={parsing} onPress={useSampleSpreadsheet}>
              Try with sample CSV
            </Button>
          </div>
        </div>
        <div mix={cappedFieldBox}>
          <TextField
            id="wizard-sheet-orch"
            label="Target orchestration per row (optional — can also be wired later in Design)"
            value={mutationName}
            placeholder="ORCH_BATCH_UPLOAD_ROW"
            onChange={(v) => {
              mutationName = v
              requestRender(handle)
            }}
          />
        </div>
        {error ? (
          <Banner tone="danger" headline="Could not read spreadsheet" guidance={error} />
        ) : null}
      </div>
    </Section>
  )
}

const CREATE_TABS: readonly (readonly [
  CreateLauncherTab,
  string,
  'layout' | 'database' | 'upload',
])[] = [
  ['jde', 'From JDE data', 'database'],
  ['templates', `Templates (${STACK_TEMPLATES.length})`, 'layout'],
  ['file', 'From Excel / CSV', 'upload'],
]

/** Task-first 3-tab starter Stack launcher: Templates gallery, JDE Data / Orchestration discovery, and Excel/CSV upload. */
export function DiscoverPanel(handle: Handle<DiscoverPanelProps>) {
  let activeTab: CreateLauncherTab = handle.props.liveAis === true ? 'jde' : 'templates'

  return () => (
    <div mix={panelGrid}>
      <div role="tablist" aria-label="Create app source" mix={createTabStrip}>
        {CREATE_TABS.map(([tabId, label, icon]) => {
          const selected = activeTab === tabId
          return (
            <button
              key={tabId}
              type="button"
              role="tab"
              aria-selected={selected}
              mix={[
                selected ? createTabActive : createTabBtn,
                on('click', () => {
                  activeTab = tabId
                  requestRender(handle)
                }),
              ]}
            >
              <Icon name={icon} size={14} />
              <span>{label}</span>
            </button>
          )
        })}
      </div>
      {activeTab === 'templates' ? (
        <TemplatesGallerySection
          existingIds={handle.props.existingIds ?? []}
          onCreateStack={handle.props.onCreateStack}
        />
      ) : null}
      {activeTab === 'jde' ? (
        <div mix={panelGrid}>
          {renderLiveJdeTablesSection(handle.props.existingIds ?? [], handle.props.onCreateStack)}
          <OptionalDiscoverSection
            client={handle.props.client}
            onCreateStack={handle.props.onCreateStack}
          />
          <ManualBuilderSection onCreateStack={handle.props.onCreateStack} />
          <LiveCallMasterDetailSection
            client={handle.props.client}
            existingIds={handle.props.existingIds}
            onCreateStack={handle.props.onCreateStack}
          />
        </div>
      ) : null}
      {activeTab === 'file' ? (
        <SpreadsheetStarterSection onCreateStack={handle.props.onCreateStack} />
      ) : null}
    </div>
  )
}

const manualDisclosure = css({
  padding: '12px 20px',
  '&[open] > summary': { marginBottom: '12px' },
})
const manualSummary = css({ fontSize: typeScale.sm, fontWeight: 600, cursor: 'pointer' })
const createTabStrip = css({
  display: 'inline-flex',
  flexWrap: 'wrap',
  gap: '4px',
  padding: '4px',
  borderRadius: '8px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  justifySelf: 'start',
})
const createTabBtn = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '6px 12px',
  borderRadius: '6px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  font: 'inherit',
  fontSize: typeScale.sm,
  fontWeight: 500,
  cursor: 'pointer',
  '&:hover': { background: color.surface, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const createTabActive = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '6px 12px',
  borderRadius: '6px',
  border: 'none',
  background: color.surface,
  color: color.text,
  font: 'inherit',
  fontSize: typeScale.sm,
  fontWeight: 600,
  cursor: 'pointer',
  boxShadow: elevation.xs,
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const galleryFilterBar = css({
  display: 'grid',
  gap: '6px',
  padding: '8px 12px',
  borderRadius: '8px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
const gallerySearchWrap = css({ maxWidth: '460px' })
const galleryPillGroup = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
})
const galleryPillLabel = css({
  minWidth: '44px',
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.textSecondary,
})
const galleryPill = css({
  appearance: 'none',
  margin: 0,
  padding: '4px 10px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.textSecondary,
  font: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 500,
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const galleryPillActive = css({
  background: color.brandTint,
  borderColor: color.brand,
  color: color.brandHover,
  fontWeight: 600,
})
const templateMetaPills = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px',
  padding: '0 4px',
})

const panelGrid = css({ display: 'grid', gap: '14px', minWidth: 0 })
const liveTableGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
  gap: '10px',
})
const liveTableCard = css({
  appearance: 'none',
  margin: 0,
  padding: '12px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  fontFamily: 'inherit',
  textAlign: 'left',
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
  height: '100%',
  cursor: 'pointer',
  transition: 'border-color 120ms ease, background-color 120ms ease',
  '&:hover': {
    borderColor: color.brand,
    background: color.brandTint,
  },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
const liveTableTop = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const liveTableTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const liveTableDesc = css({ fontSize: typeScale.xs, lineHeight: 1.4 })
const templateGrid = css({
  display: 'grid',
  // Wide enough that a card's three description lines hold the longest template description.
  gridTemplateColumns: 'repeat(auto-fill, minmax(min(330px, 100%), 1fr))',
  gap: '12px',
})
const templateCard = css({
  appearance: 'none',
  margin: 0,
  padding: '8px 10px 10px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  fontFamily: 'inherit',
  textAlign: 'left',
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  cursor: 'pointer',
  transition: 'border-color 120ms ease, background-color 120ms ease, box-shadow 120ms ease',
  '&:hover': {
    borderColor: color.brand,
    background: color.brandTint,
    boxShadow: `0 2px 8px color-mix(in srgb, ${color.brand} 12%, transparent)`,
  },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
const templateTopRow = css({
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '8px',
  marginTop: '4px',
  padding: '0 4px',
})
const templateTitleGroup = css({
  display: 'inline-flex',
  alignItems: 'flex-start',
  gap: '6px',
  minWidth: 0,
})
const templateIconWrap = css({
  flexShrink: 0,
  display: 'inline-flex',
  paddingTop: '2px',
})
const templateActionCue = css({
  marginTop: 'auto',
  padding: '4px 4px 0',
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.brand,
})
const templateCatPill = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  borderRadius: '999px',
  padding: '1px 8px',
  lineHeight: 1.5,
  flexShrink: 0,
  whiteSpace: 'nowrap',
})
const templateTitle = css({ fontSize: density.bodyFontSize, fontWeight: 600, color: color.text })
const templateDesc = css({
  fontSize: typeScale.xs,
  lineHeight: 1.4,
  padding: '0 4px',
  display: '-webkit-box',
  WebkitLineClamp: 3,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
})
const introCopy = css({ margin: 0, fontSize: typeScale.sm, lineHeight: 1.45 })
const buttonRow = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' })
const cappedFormBox = css({ display: 'grid', gap: '14px', maxWidth: '920px', width: '100%' })
const excelFormWrap = css({ display: 'grid', gap: '14px', width: '100%' })
const cappedFieldBox = css({ maxWidth: '560px', width: '100%' })
const inlineHint = css({ fontSize: typeScale.xs })
const dropZoneBox = css({
  display: 'grid',
  justifyItems: 'center',
  textAlign: 'center',
  gap: '8px',
  padding: '28px 20px',
  borderRadius: '10px',
  border: `2px dashed ${color.borderStrong}`,
  background: color.surfaceSubtle,
  transition: 'border-color 120ms ease, background-color 120ms ease',
})
const dropZoneActive = css({
  borderColor: color.brand,
  background: color.brandTint,
})
const dropZoneIconWrap = css({
  width: '44px',
  height: '44px',
  borderRadius: '10px',
  background: color.brandTint,
  display: 'grid',
  placeItems: 'center',
})
const dropZoneTitle = css({ fontSize: typeScale.md, fontWeight: 600, color: color.text })
const dropZoneActions = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '10px',
  marginTop: '6px',
})
const discoverBar = css({ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'end' })
const listStyle = css({ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: '8px' })
const listItem = css({
  padding: '12px 14px',
  display: 'flex',
  flexWrap: 'wrap',
  gap: '12px',
  justifyContent: 'space-between',
  alignItems: 'center',
})
const itemBody = css({ display: 'grid', gap: '4px', flex: '1 1 320px', minWidth: 0 })
const itemHeader = css({ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' })
const itemName = css({ fontSize: density.bodyFontSize, color: color.text, wordBreak: 'break-word' })
const itemDesc = css({ margin: 0, fontSize: typeScale.sm, lineHeight: 1.4 })
const itemActions = css({ display: 'flex', gap: '8px', flexShrink: 0 })
