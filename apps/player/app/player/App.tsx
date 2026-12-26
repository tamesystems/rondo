import { css, ref, type Handle, type RemixNode } from 'remix/component'

import {
  connectHost,
  createHttpOrchestrationClient,
  findHost,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import {
  createStackHostController,
  loadJdeUserRoles,
  StackRenderer,
  walkBlockTree,
  type CatalogStackEntry,
  type HostOperatingContext,
  type StackHostController,
  type StackSpec,
  type VerifyStackEnvelopeOptions,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  card,
  color,
  density,
  elevation,
  FilterBar,
  font,
  hmiDensityScope,
  Icon,
  muted,
  nextThemeMode,
  observeResize,
  PageHeader,
  PageShell,
  readSavedTheme,
  requestRender,
  saveTheme,
  StateScreen,
  StatusBadge,
  TextField,
  typeScale,
  type ThemeMode,
} from '@tamesystems/rondo-ui'

import { buildVersion, config } from './app-config.ts'
import { createOfflinePlayerHost } from './dev-mock.ts'
import {
  applyPersonalizeOverlay,
  buildShareableStackUrl,
  loadPersonalizeOverlay,
  loadPinnedIds,
  loadRecentIds,
  recordRecentId,
  savePersonalizeOverlay,
  sortEntriesByPrefs,
  togglePinnedId,
  type StackPersonalizeOverlay,
} from './player-prefs.ts'

export interface StackPlayerAppProps {
  readonly enterpriseOne?: EnterpriseOne | undefined
  readonly initialStackId?: string | undefined
  readonly embedded?: boolean | undefined
  readonly verifyOptions?: VerifyStackEnvelopeOptions | undefined
  readonly trustConfigurationError?: string | undefined
  readonly operatingContext?: HostOperatingContext | undefined
}

/** Container widths under this many pixels get the handheld layout and touch-sized chrome. */
const HANDHELD_MAX_WIDTH = 600

type PlayerViewport = 'desktop' | 'handheld'

/** Derives the viewport from the measured width of the Player body, not the window. */
function trackPlayerViewport(onChange: () => void) {
  let viewport: PlayerViewport = 'desktop'
  const measure = ref((node: Element, signal) => {
    const update = () => {
      const width = node.getBoundingClientRect().width
      const next = width > 0 && width < HANDHELD_MAX_WIDTH ? 'handheld' : 'desktop'
      if (next !== viewport && !signal.aborted) {
        viewport = next
        onChange()
      }
    }
    observeResize(node, signal, update)
    update()
  })
  return { current: () => viewport, measure }
}

function touchScopeFor(viewport: PlayerViewport): typeof hmiDensityScope | undefined {
  return viewport === 'handheld' ? hmiDensityScope : undefined
}

interface ResolvedConnection {
  readonly enterpriseOne?: EnterpriseOne | undefined
  readonly isOfflineMock: boolean
  readonly error?: string | undefined
}

function connectPlayer(): ResolvedConnection {
  try {
    const host = findHost()
    if (host !== undefined) {
      return { enterpriseOne: connectHost(host), isOfflineMock: false }
    }
    if (import.meta.env.DEV) {
      if (config.aisProxyPath !== undefined) {
        return {
          enterpriseOne: {
            client: createHttpOrchestrationClient(config.aisProxyPath),
            user: { userId: config.devUserId ?? 'DEV_PROXY_USER', environment: 'Live AIS' },
          },
          isOfflineMock: false,
        }
      }
      return { enterpriseOne: createOfflinePlayerHost(config.devUserId), isOfflineMock: true }
    }
    return {
      isOfflineMock: false,
      error: 'Open Rondo Player from JD Edwards EnterpriseOne to continue.',
    }
  } catch (caught: unknown) {
    return {
      isOfflineMock: false,
      error: caught instanceof Error ? caught.message : String(caught),
    }
  }
}

function readDeepLinkStackId(): string | undefined {
  if (typeof window === 'undefined') {
    return undefined
  }
  const value = new URLSearchParams(window.location.search).get('stack')?.trim()
  return value && value !== '' ? value : undefined
}

function readEmbedMode(): boolean {
  if (typeof window === 'undefined') {
    return false
  }
  const params = new URLSearchParams(window.location.search)
  return params.get('embed') === '1' || params.get('cafeone') === '1'
}

function matchesModeFilter(
  entry: CatalogStackEntry,
  modeFilter: string,
  pinned: ReadonlySet<string>,
): boolean {
  if (modeFilter === 'pinned') {
    return pinned.has(entry.id)
  }
  if (modeFilter === 'query') {
    return !entry.mutating
  }
  if (modeFilter === 'mutation') {
    return entry.mutating
  }
  return true
}

function matchesSearchQuery(entry: CatalogStackEntry, query: string): boolean {
  if (query === '') {
    return true
  }
  return (
    entry.title.toLowerCase().includes(query) ||
    entry.subtitle.toLowerCase().includes(query) ||
    entry.category.toLowerCase().includes(query)
  )
}

function filterEntries(
  entries: readonly CatalogStackEntry[],
  search: string,
  modeFilter: string,
  categoryFilter: string,
  pinnedIds: readonly string[],
  recentIds: readonly string[],
  showDrafts: boolean,
): readonly CatalogStackEntry[] {
  const query = search.trim().toLowerCase()
  const pinned = new Set(pinnedIds)
  const filtered = entries.filter(
    (entry) =>
      (showDrafts || entry.status !== 'draft') &&
      matchesModeFilter(entry, modeFilter, pinned) &&
      (categoryFilter === '' || entry.category === categoryFilter) &&
      matchesSearchQuery(entry, query),
  )
  return sortEntriesByPrefs(filtered, pinnedIds, recentIds)
}

function collectCategoryOptions(
  entries: readonly CatalogStackEntry[],
): { readonly value: string; readonly label: string; readonly count: number }[] {
  const counts = new Map<string, number>()
  for (const entry of entries) {
    const cat = entry.category.trim()
    if (cat !== '') {
      counts.set(cat, (counts.get(cat) ?? 0) + 1)
    }
  }
  if (counts.size < 2) {
    return []
  }
  return [
    { value: '', label: 'All categories', count: entries.length },
    ...[...counts.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([cat, count]) => ({ value: cat, label: cat, count })),
  ]
}

/** A one-sentence card subtitle reads as a label, without its closing period; longer copy keeps its punctuation. */
function cardSubtitleCopy(subtitle: string): string {
  const text = subtitle.trim()
  return /[.!?…]\s/.test(text) ? text : text.replace(/(?<!\.)\.$/, '')
}

function catalogCardBody(entry: CatalogStackEntry): RemixNode {
  return (
    <div mix={cardBody}>
      <h2 mix={cardTitle}>{entry.title}</h2>
      {entry.subtitle ? <p mix={[muted, cardCopy]}>{cardSubtitleCopy(entry.subtitle)}</p> : null}
      {entry.touches ? <p mix={cardTouches}>{entry.touches}</p> : null}
    </div>
  )
}

function renderLauncherGrid(options: {
  readonly entries: readonly CatalogStackEntry[]
  readonly pinnedIds: readonly string[]
  readonly recentIds: readonly string[]
  readonly openingKey: string | undefined
  readonly copiedId: string | undefined
  readonly onTogglePin: (stackId: string) => void
  readonly onCopyLink: (stackId: string) => void
  readonly onOpen: (entry: CatalogStackEntry) => void
}): RemixNode {
  const pinned = new Set(options.pinnedIds)
  const recent = new Set(options.recentIds.slice(0, 3))
  return (
    <div mix={launcherGrid}>
      {options.entries.map((entry) => {
        const opening = options.openingKey === entry.mediaObjectKey
        const isPinned = pinned.has(entry.id)
        const isRecent = recent.has(entry.id)
        const copied = options.copiedId === entry.id
        return (
          <article key={entry.id} mix={[card, stackCard]}>
            <div mix={cardMetaRow}>
              <div mix={cardMetaLeft}>
                <StatusBadge
                  tone={entry.mutating ? 'warning' : 'info'}
                  icon={entry.mutating ? 'pencil' : 'info'}
                  label={entry.mutating ? 'Updates JDE' : 'Read-only'}
                />
                {entry.status === 'draft' ? (
                  <StatusBadge tone="neutral" icon="info" label="Draft" />
                ) : null}
                {entry.category ? <span mix={categoryPill}>{entry.category}</span> : null}
                {isRecent ? <span mix={recentPill}>Recent</span> : null}
              </div>
              <Button size="sm" variant="ghost" onPress={() => options.onTogglePin(entry.id)}>
                <Icon name="star" size={14} color={isPinned ? color.brand : color.textSecondary} />
                {isPinned ? 'Pinned' : 'Pin'}
              </Button>
            </div>
            {catalogCardBody(entry)}
            <div mix={cardFooter}>
              <Button size="sm" variant="ghost" onPress={() => options.onCopyLink(entry.id)}>
                <Icon name="link" size={13} />
                {copied ? 'Copied' : 'Copy link'}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={options.openingKey !== undefined}
                loading={opening}
                onPress={() => options.onOpen(entry)}
              >
                {opening ? 'Opening…' : 'Open'}
                <Icon name="arrowRight" size={13} />
              </Button>
            </div>
          </article>
        )
      })}
    </div>
  )
}

interface LauncherState {
  readonly isOfflineMock: boolean
  readonly environment: string | undefined
  readonly loadingCatalog: boolean
  readonly catalogError: string | undefined
  readonly catalogWarnings: readonly string[]
  readonly openError: string | undefined
  readonly entries: readonly CatalogStackEntry[]
  readonly pinnedIds: readonly string[]
  readonly recentIds: readonly string[]
  readonly copiedId: string | undefined
  /** The running app's Activity log, once it has entries: the count and the opener StackRenderer hands over. */
  readonly activity: PlayerAppState['activity']
  readonly onActivityControl: (count: number, open: () => void) => void
  readonly search: string
  readonly modeFilter: string
  readonly categoryFilter: string
  readonly showDrafts: boolean
  readonly openingKey: string | undefined
  readonly onRetryCatalog: () => void
  readonly onUseOfflineDemo?: (() => void) | undefined
  readonly onSearch: (value: string) => void
  readonly onModeFilter: (value: string) => void
  readonly onCategoryFilter: (value: string) => void
  readonly onToggleDrafts: () => void
  readonly onTogglePin: (stackId: string) => void
  readonly onCopyLink: (stackId: string) => void
  readonly onOpen: (entry: CatalogStackEntry) => void
}

function catalogFilters(state: LauncherState, entries: readonly CatalogStackEntry[]) {
  const showFilters = entries.length >= 8
  const categoryOptions = showFilters ? collectCategoryOptions(entries) : []
  const filters = showFilters ? state : { modeFilter: '', categoryFilter: '' }
  return { showFilters, categoryOptions, filters }
}

/** Says why no cards show: the search, the filters, or nothing published for the user's roles. */
function catalogEmptyState(state: LauncherState, hasApps: boolean): RemixNode {
  if (state.search.trim() !== '') {
    return (
      <StateScreen
        icon="search"
        tone="neutral"
        title="No matching apps"
        message="No published apps match your search."
        actions={
          <Button variant="secondary" onPress={() => state.onSearch('')}>
            Clear search
          </Button>
        }
      />
    )
  }
  if (hasApps) {
    return (
      <StateScreen
        icon="info"
        tone="neutral"
        title="No matching apps"
        message="No published apps match these filters."
      />
    )
  }
  return (
    <StateScreen
      icon="info"
      tone="neutral"
      title="No apps yet"
      message={`No apps are published for your roles on ${state.environment ?? 'this environment'}. Ask your JDE administrator to publish an app for one of your roles.`}
    />
  )
}

/** A missing catalog is the administrator's to install; anything else is worth another try. */
function catalogErrorMessage(details: string, environment: string | undefined): string {
  return /endpoint not defined|E1STACKS_ORCH_/i.test(details)
    ? `Rondo apps aren't set up on ${environment ?? 'this environment'} yet. Ask your JDE administrator to install the Rondo catalog.`
    : "JD Edwards didn't respond. Check your sign-in and try again."
}

function renderLauncherContent(state: LauncherState): RemixNode {
  if (state.catalogError) {
    const details = state.catalogError
    return (
      <StateScreen
        icon="alert"
        tone="danger"
        title="Could not load your apps"
        message={catalogErrorMessage(details, state.environment)}
        technicalDetails={details}
        actions={
          <div
            mix={css({ display: 'flex', flexWrap: 'wrap', gap: '8px', justifyContent: 'center' })}
          >
            <Button variant="primary" onPress={state.onRetryCatalog}>
              Try loading again
            </Button>
            {state.onUseOfflineDemo ? (
              <Button variant="secondary" onPress={state.onUseOfflineDemo}>
                Use offline demo catalog
              </Button>
            ) : null}
            <Button variant="ghost" onPress={() => void navigator.clipboard?.writeText(details)}>
              <Icon name="copy" size={14} />
              Copy details
            </Button>
          </div>
        }
      />
    )
  }
  if (state.loadingCatalog) {
    return (
      <Banner
        tone="info"
        headline="Loading your apps…"
        guidance="Checking your EnterpriseOne roles and published apps."
      />
    )
  }
  const draftCount = state.entries.filter((entry) => entry.status === 'draft').length
  const visiblePool = state.showDrafts
    ? state.entries
    : state.entries.filter((entry) => entry.status !== 'draft')
  const pinnedSet = new Set(state.pinnedIds)
  const pinnedCount = visiblePool.filter((entry) => pinnedSet.has(entry.id)).length
  const actions = visiblePool.filter((entry) => entry.mutating).length
  const { showFilters, categoryOptions, filters } = catalogFilters(state, visiblePool)
  const shown = filterEntries(
    state.entries,
    state.search,
    filters.modeFilter,
    filters.categoryFilter,
    state.pinnedIds,
    state.recentIds,
    state.showDrafts,
  )
  return (
    <>
      <div mix={[card, filterPanel]}>
        <div mix={filterTopRow}>
          <div mix={searchWrap}>
            <TextField
              id="player-search"
              label="Find an app by name or category"
              value={state.search}
              onChange={state.onSearch}
            />
          </div>
          <div mix={filterControls}>
            {showFilters ? (
              <FilterBar
                label="Filter by type"
                value={state.modeFilter}
                options={[
                  { value: '', label: 'All', count: visiblePool.length },
                  ...(pinnedCount > 0
                    ? [{ value: 'pinned', label: 'Pinned', count: pinnedCount }]
                    : []),
                  { value: 'query', label: 'Read-only', count: visiblePool.length - actions },
                  { value: 'mutation', label: 'Updates JDE', count: actions },
                ]}
                onChange={state.onModeFilter}
              />
            ) : null}
            {draftCount > 0 ? (
              <Button
                size="sm"
                variant={state.showDrafts ? 'primary' : 'secondary'}
                onPress={state.onToggleDrafts}
              >
                {state.showDrafts ? `Hide drafts (${draftCount})` : `Show drafts (${draftCount})`}
              </Button>
            ) : null}
            <Button size="sm" variant="secondary" onPress={state.onRetryCatalog}>
              <Icon name="rotate" size={14} />
              Refresh
            </Button>
          </div>
        </div>
        {categoryOptions.length > 0 ? (
          <div mix={categoryBarRow}>
            <FilterBar
              label="Filter by category"
              value={state.categoryFilter}
              options={categoryOptions}
              onChange={state.onCategoryFilter}
            />
          </div>
        ) : null}
      </div>
      {shown.length === 0
        ? catalogEmptyState(state, visiblePool.length > 0)
        : renderLauncherGrid({
            entries: shown,
            pinnedIds: state.pinnedIds,
            recentIds: state.recentIds,
            openingKey: state.openingKey,
            copiedId: state.copiedId,
            onTogglePin: state.onTogglePin,
            onCopyLink: state.onCopyLink,
            onOpen: state.onOpen,
          })}
    </>
  )
}

function canAuthorStacks(e1: EnterpriseOne | undefined): boolean {
  const auth = e1?.user.udoAuthority
  return auth?.canCreate === true || auth?.canPublish === true
}

function triggerRemixInStudio(e1: EnterpriseOne, spec: StackSpec): 'opened' | 'copied' {
  if (config.studioPageKey && e1.openPage?.(config.studioPageKey, spec.meta.id)) {
    return 'opened'
  }
  if (config.studioUrl && typeof window !== 'undefined') {
    const target = buildShareableStackUrl(config.studioUrl, spec.meta.id)
    window.open(target, '_blank', 'noopener,noreferrer')
    return 'opened'
  }
  if (typeof navigator !== 'undefined') {
    void navigator.clipboard?.writeText(JSON.stringify(spec, null, 2))
  }
  return 'copied'
}

function collectStackTableColumns(
  spec: StackSpec,
): readonly { readonly key: string; readonly label: string }[] {
  const seen = new Map<string, string>()
  for (const card of spec.cards) {
    walkBlockTree(card.blocks, (block) => {
      if (block.kind === 'table') {
        for (const col of block.columns) {
          seen.set(col.key, col.label)
        }
      }
    })
  }
  return [...seen.entries()].map(([key, label]) => ({ key, label }))
}

function renderPlayerPersonalizePanel(options: {
  readonly spec: StackSpec
  readonly overlay: StackPersonalizeOverlay
  readonly onChange: (next: StackPersonalizeOverlay) => void
  readonly onReset: () => void
  readonly touchScope: typeof hmiDensityScope | undefined
}): RemixNode {
  const cols = collectStackTableColumns(options.spec)
  const hiddenSet = new Set(options.overlay.hiddenColumns)
  return (
    <div mix={[card, personalizeBox, options.touchScope]} data-player-personalize="true">
      <div mix={personalizeHead}>
        <strong mix={cardTitle}>Personalize this view (your browser only)</strong>
        <Button size="sm" variant="ghost" onPress={options.onReset}>
          Reset to default
        </Button>
      </div>
      <TextField
        id="player-personalize-title"
        label="Your title for this page"
        value={options.overlay.customTitle ?? ''}
        placeholder={options.spec.meta.title}
        onChange={(val) =>
          options.onChange({
            ...options.overlay,
            customTitle: val.trim() || undefined,
          })
        }
      />
      {cols.length > 1 ? (
        <div mix={personalizeCols}>
          <span mix={personalizeFieldLabel}>Columns</span>
          <div mix={personalizeColRow}>
            {cols.map((col) => {
              const hidden = hiddenSet.has(col.key)
              return (
                <Button
                  key={col.key}
                  size="sm"
                  variant={hidden ? 'ghost' : 'secondary'}
                  onPress={() => {
                    const nextHidden = hidden
                      ? options.overlay.hiddenColumns.filter((k) => k !== col.key)
                      : [...options.overlay.hiddenColumns, col.key]
                    options.onChange({ ...options.overlay, hiddenColumns: nextHidden })
                  }}
                >
                  {hidden ? `+ Show ${col.label}` : `✓ ${col.label}`}
                </Button>
              )
            })}
          </div>
        </div>
      ) : null}
    </div>
  )
}

interface PlayerBodyOptions {
  readonly conn: ResolvedConnection
  readonly activeSpec: StackSpec | undefined
  readonly roles: readonly string[] | undefined
  readonly operatingContext: HostOperatingContext | undefined
  readonly viewport: PlayerViewport
  readonly measureViewport: ReturnType<typeof ref>
  readonly onSwitchBranchPlant: (branchPlant: string) => void
  readonly remixedId: string | undefined
  readonly personalizeOpen: boolean
  readonly personalizeOverlay: StackPersonalizeOverlay
  readonly moreOpen: boolean
  readonly onToggleMore: () => void
  readonly onTogglePersonalize: () => void
  readonly onChangePersonalize: (next: StackPersonalizeOverlay) => void
  readonly onResetPersonalize: () => void
  readonly launcher: LauncherState
  readonly onBack: () => void
  readonly onRemix: (e1: EnterpriseOne, spec: StackSpec) => void
}

/** Back, then the secondary actions: inline on a desktop, folded into a More actions menu on a handheld. */
function runningAppChrome(
  options: PlayerBodyOptions,
  e1: EnterpriseOne,
  activeSpec: StackSpec,
): RemixNode {
  const copied = options.launcher.copiedId === activeSpec.meta.id
  const remixed = options.remixedId === activeSpec.meta.id
  const handheld = options.viewport === 'handheld'
  const secondaryActions = (
    <>
      <Button
        size="sm"
        variant="ghost"
        onPress={() => options.launcher.onCopyLink(activeSpec.meta.id)}
      >
        <Icon name="link" size={14} />
        {copied ? 'Link copied' : 'Copy direct link'}
      </Button>
      <Button
        size="sm"
        variant={options.personalizeOpen ? 'secondary' : 'ghost'}
        ariaExpanded={options.personalizeOpen}
        onPress={options.onTogglePersonalize}
      >
        <Icon name="sliders" size={14} />
        Personalize
      </Button>
      {canAuthorStacks(e1) ? (
        <Button size="sm" variant="secondary" onPress={() => options.onRemix(e1, activeSpec)}>
          <Icon name="sparkles" size={14} />
          {remixed ? 'Copied JSON for Studio' : 'Remix in Studio'}
        </Button>
      ) : null}
      {options.launcher.activity ? (
        <Button size="sm" variant="ghost" onPress={options.launcher.activity.open}>
          <Icon name="activity" size={14} />
          {`Activity (${options.launcher.activity.count})`}
        </Button>
      ) : null}
    </>
  )
  return (
    <div mix={[backRow, touchScopeFor(options.viewport)]}>
      <Button size="sm" variant="secondary" onPress={options.onBack}>
        <span aria-hidden="true">←</span> All apps
      </Button>
      {handheld ? (
        <Button
          size="sm"
          variant={options.moreOpen ? 'secondary' : 'ghost'}
          ariaExpanded={options.moreOpen}
          onPress={options.onToggleMore}
        >
          More actions
          <Icon name="chevronDown" size={14} />
        </Button>
      ) : (
        secondaryActions
      )}
      {handheld && options.moreOpen ? (
        <div role="group" aria-label="More actions" mix={moreActions}>
          {secondaryActions}
        </div>
      ) : null}
    </div>
  )
}

function renderPlayerBody(options: PlayerBodyOptions): RemixNode {
  const e1 = options.conn.enterpriseOne
  const touchScope = touchScopeFor(options.viewport)
  if (options.conn.error || e1 === undefined) {
    return (
      <StateScreen
        icon="alert"
        tone="warning"
        title="Open Rondo Player from JD Edwards"
        message={
          options.conn.error ?? 'Open Rondo Player from JD Edwards EnterpriseOne to continue.'
        }
        actions={
          <Button variant="primary" onPress={() => window.location.reload()}>
            <Icon name="rotate" />
            Reload
          </Button>
        }
      />
    )
  }
  const activeSpec = options.activeSpec
  if (activeSpec !== undefined) {
    return (
      <div mix={[stackGap, options.measureViewport]}>
        {runningAppChrome(options, e1, activeSpec)}
        {options.launcher.isOfflineMock ? (
          <Banner
            tone="info"
            headline="Simulated offline preview"
            guidance="Running against the local JDE mock; nothing is sent to JD Edwards."
          />
        ) : null}
        {options.personalizeOpen
          ? renderPlayerPersonalizePanel({
              spec: activeSpec,
              overlay: options.personalizeOverlay,
              onChange: options.onChangePersonalize,
              onReset: options.onResetPersonalize,
              touchScope,
            })
          : null}
        <StackRenderer
          spec={applyPersonalizeOverlay(activeSpec, options.personalizeOverlay)}
          enterpriseOne={e1}
          effectMode={options.launcher.isOfflineMock ? 'demo' : 'live'}
          roles={options.roles}
          viewport={options.viewport}
          operatingContext={options.operatingContext}
          onSwitchBranchPlant={options.onSwitchBranchPlant}
          onActivityControl={options.launcher.onActivityControl}
        />
      </div>
    )
  }
  return (
    <div mix={[stackGap, touchScope, options.measureViewport]}>
      {options.launcher.isOfflineMock ? (
        <Banner
          tone="info"
          headline="Offline Rondo Player preview"
          guidance="Loaded simulated role-scoped apps from the local JDE catalog mock."
        />
      ) : null}
      {options.launcher.catalogWarnings.map((warning) => (
        <Banner key={warning} tone="warning" headline="Partial catalog loaded" guidance={warning} />
      ))}
      {options.launcher.openError ? (
        <Banner tone="danger" headline="Could not open app" guidance={options.launcher.openError} />
      ) : null}
      {renderLauncherContent(options.launcher)}
    </div>
  )
}

interface PlayerAppState {
  fallback: ResolvedConnection | undefined
  catalogLoaded: boolean
  loadingCatalog: boolean
  catalogError: string | undefined
  catalogWarnings: readonly string[]
  entries: readonly CatalogStackEntry[]
  pinnedIds: readonly string[]
  recentIds: readonly string[]
  copiedId: string | undefined
  remixedId: string | undefined
  search: string
  modeFilter: string
  categoryFilter: string
  showDrafts: boolean
  openingKey: string | undefined
  openError: string | undefined
  activeSpec: StackSpec | undefined
  activity: { readonly count: number; readonly open: () => void } | undefined
  /** F95921 roles loaded for a sign-in that carries no role of its own. */
  roles: readonly string[] | undefined
}

/** A sign-in with no role shows the first loaded role, and how many more the user holds. */
function headerUser(user: EnterpriseOne['user'], roles: readonly string[] = []) {
  const [first, ...rest] = roles
  const loaded = rest.length > 0 ? `${first} +${rest.length}` : first
  return { ...user, role: user.role?.trim() || loaded }
}

function createInitialPlayerState(): PlayerAppState {
  return {
    fallback: undefined,
    catalogLoaded: false,
    loadingCatalog: false,
    catalogError: undefined,
    catalogWarnings: [],
    entries: [],
    pinnedIds: [],
    recentIds: [],
    copiedId: undefined,
    remixedId: undefined,
    search: '',
    modeFilter: '',
    categoryFilter: '',
    showDrafts: false,
    openingKey: undefined,
    openError: undefined,
    activeSpec: undefined,
    activity: undefined,
    roles: undefined,
  }
}

function buildPlayerLauncherState(options: {
  readonly st: PlayerAppState
  readonly conn: ResolvedConnection
  readonly e1: EnterpriseOne | undefined
  readonly onRender: () => void
  readonly onLoadCatalog: (e1: EnterpriseOne) => void
  readonly onOpenEntry: (e1: EnterpriseOne, entry: CatalogStackEntry) => void
}): LauncherState {
  const { st, conn, e1, onRender, onLoadCatalog, onOpenEntry } = options
  return {
    isOfflineMock: conn.isOfflineMock,
    environment: e1?.user.environment,
    loadingCatalog: st.loadingCatalog,
    catalogError: st.catalogError,
    catalogWarnings: st.catalogWarnings,
    openError: st.openError,
    entries: st.entries,
    pinnedIds: st.pinnedIds,
    recentIds: st.recentIds,
    copiedId: st.copiedId,
    activity: st.activity,
    onActivityControl: (count, open) => {
      st.activity = count > 0 ? { count, open } : undefined
      onRender()
    },
    search: st.search,
    modeFilter: st.modeFilter,
    categoryFilter: st.categoryFilter,
    showDrafts: st.showDrafts,
    openingKey: st.openingKey,
    onRetryCatalog: () => {
      if (e1 !== undefined) {
        onLoadCatalog(e1)
      }
    },
    onUseOfflineDemo:
      !conn.isOfflineMock && import.meta.env.DEV && findHost() === undefined
        ? () => {
            const offlineE1 = createOfflinePlayerHost(config.devUserId)
            st.fallback = { enterpriseOne: offlineE1, isOfflineMock: true }
            st.catalogError = undefined
            onLoadCatalog(offlineE1)
          }
        : undefined,
    onSearch: (value) => {
      st.search = value
      onRender()
    },
    onModeFilter: (value) => {
      st.modeFilter = value
      onRender()
    },
    onCategoryFilter: (value) => {
      st.categoryFilter = value
      onRender()
    },
    onToggleDrafts: () => {
      st.showDrafts = !st.showDrafts
      onRender()
    },
    onTogglePin: (stackId) => {
      if (e1 !== undefined) {
        st.pinnedIds = togglePinnedId(e1.user.userId, stackId)
        onRender()
      }
    },
    onCopyLink: (stackId) => {
      if (typeof window !== 'undefined') {
        const url = buildShareableStackUrl(window.location.href, stackId)
        void navigator.clipboard?.writeText(url)
      }
      st.copiedId = stackId
      onRender()
    },
    onOpen: (entry) => {
      if (e1 !== undefined) {
        onOpenEntry(e1, entry)
      }
    },
  }
}

function shellDir(e1: EnterpriseOne | undefined): 'rtl' | undefined {
  return e1?.user.isRtl ? 'rtl' : undefined
}

function renderTrustConfigurationError(
  message: string,
  theme: ThemeMode,
  onToggleTheme: () => void,
): RemixNode {
  const embeddedInJas = findHost() !== undefined
  return (
    <PageShell
      theme={theme}
      compact={embeddedInJas}
      header={
        <PageHeader
          title="Rondo Player"
          subtitle="Trust configuration error"
          version={buildVersion}
          theme={theme}
          compact={embeddedInJas}
          onToggleTheme={onToggleTheme}
        />
      }
    >
      <StateScreen
        icon="alert"
        tone="danger"
        title="Player trust configuration is invalid"
        message={`${message} Re-package the Classic Page with a valid trust manifest.`}
      />
    </PageShell>
  )
}

function renderEmbeddedPlayer(
  spec: StackSpec,
  e1: EnterpriseOne,
  isOfflineMock: boolean,
  theme: ThemeMode,
  operatingContext: HostOperatingContext | undefined,
  onSwitchBranchPlant: (branchPlant: string) => void,
  viewport: PlayerViewport,
  measureViewport: ReturnType<typeof ref>,
  roles: readonly string[] | undefined,
): RemixNode {
  return (
    <main
      dir={shellDir(e1)}
      data-embed-mode="cafeone"
      class={theme === 'dark' ? 'oj-color-invert' : undefined}
      mix={[embedMain, measureViewport]}
    >
      {isOfflineMock ? (
        <Banner
          tone="info"
          headline="Simulated offline preview"
          guidance="Running against the local JDE mock; nothing is sent to JD Edwards."
        />
      ) : null}
      <StackRenderer
        spec={spec}
        enterpriseOne={e1}
        effectMode={isOfflineMock ? 'demo' : 'live'}
        roles={roles}
        viewport={viewport}
        operatingContext={operatingContext}
        onSwitchBranchPlant={onSwitchBranchPlant}
      />
    </main>
  )
}

function resolvePlayerHeaderSubtitle(
  activeSpec: StackSpec | undefined,
  e1: EnterpriseOne | undefined,
): string | undefined {
  if (activeSpec !== undefined) {
    return activeSpec.meta.subtitle
  }
  const auth = e1?.user.udoAuthority
  if (auth?.canCreate || auth?.canPublish) {
    return 'Published EnterpriseOne apps · Author access'
  }
  return 'Published EnterpriseOne apps for your roles'
}

/** The JDE objects the running app's catalog card listed: the header keeps them in view, never cut off. */
function runningAppTouches(st: PlayerAppState): string | undefined {
  return st.entries.find((entry) => entry.id === st.activeSpec?.meta.id)?.touches
}

function createPlayerCatalogLoader(options: {
  readonly st: PlayerAppState
  readonly getProps: () => StackPlayerAppProps
  readonly onSpecOpened: (userId: string, specId: string) => void
  readonly onRender: () => void
}) {
  const { st, getProps, onSpecOpened, onRender } = options
  let controller: StackHostController | undefined
  let controllerUserKey = ''
  let openedOnce = false

  function ensureController(e1: EnterpriseOne): StackHostController {
    const key = `${e1.user.userId}|${e1.user.environment ?? ''}`
    if (controller === undefined || controllerUserKey !== key) {
      controller?.dispose()
      controllerUserKey = key
      controller = createStackHostController({
        mode: 'catalog',
        enterpriseOne: e1,
        verifyOptions: getProps().verifyOptions,
        operatingContext: getProps().operatingContext,
        onChange: () => {
          const snap = controller?.getSnapshot()
          if (snap === undefined) {
            return
          }
          st.entries = snap.catalog
          st.catalogWarnings = snap.catalogWarnings
          st.loadingCatalog = snap.phase === 'loadingCatalog'
          if (snap.phase === 'runningSpec' && snap.activeSpec !== undefined) {
            st.activeSpec = snap.activeSpec
          }
          onRender()
        },
      })
    }
    return controller
  }

  async function openEntry(e1: EnterpriseOne, entry: CatalogStackEntry) {
    openedOnce = true
    const ctrl = ensureController(e1)
    st.openingKey = entry.mediaObjectKey
    st.openError = undefined
    onRender()
    const loadedSpec = await ctrl.openStack(entry)
    const snap = ctrl.getSnapshot()
    st.openingKey = undefined
    if (loadedSpec !== undefined) {
      st.activeSpec = loadedSpec
      st.activity = undefined
      st.recentIds = recordRecentId(e1.user.userId, entry.id)
      onSpecOpened(e1.user.userId, loadedSpec.meta.id)
    } else if (snap.error !== undefined) {
      st.openError = snap.error
    }
    onRender()
  }

  async function loadCatalog(e1: EnterpriseOne) {
    const ctrl = ensureController(e1)
    st.catalogError = undefined
    st.roles = undefined
    if (!e1.user.role?.trim()) {
      void loadJdeUserRoles(e1).then((loaded) => {
        if (controller === ctrl) {
          st.roles = loaded.roles
          onRender()
        }
      })
    }
    st.pinnedIds = loadPinnedIds(e1.user.userId)
    st.recentIds = loadRecentIds(e1.user.userId)
    const stacks = await ctrl.loadCatalog()
    const snap = ctrl.getSnapshot()
    if (snap.error !== undefined) {
      st.catalogError = snap.error
    }
    const deepLink = getProps().initialStackId ?? readDeepLinkStackId()
    const match = deepLink ? stacks.find((item) => item.id === deepLink) : undefined
    if (match !== undefined && !openedOnce) {
      void openEntry(e1, match)
    }
    onRender()
  }

  return {
    openEntry,
    loadCatalog,
    getController: () => controller,
  }
}

function resolveInitialPlayerTheme(): ThemeMode {
  const urlTheme =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('theme') : null
  if (urlTheme === 'dark' || urlTheme === 'light' || urlTheme === 'high-contrast') {
    return urlTheme
  }
  return readSavedTheme()
}

/** Mode A Single-Deploy HyperCard Player: loads authorized Stacks from JDE Media Objects. */
export function StackPlayerApp(handle: Handle<StackPlayerAppProps>) {
  const st = createInitialPlayerState()
  const onRender = () => requestRender(handle)
  let theme: ThemeMode = resolveInitialPlayerTheme()
  let personalizeOpen = false
  let moreOpen = false
  let personalizeOverlay: StackPersonalizeOverlay = { hiddenColumns: [] }
  const viewportTracker = trackPlayerViewport(onRender)
  const toggleTheme = () => {
    theme = nextThemeMode(theme)
    saveTheme(theme)
    onRender()
  }

  function resolveConnection(): ResolvedConnection {
    if (handle.props.enterpriseOne !== undefined) {
      return { enterpriseOne: handle.props.enterpriseOne, isOfflineMock: false }
    }
    st.fallback ??= connectPlayer()
    return st.fallback
  }

  const { openEntry, loadCatalog, getController } = createPlayerCatalogLoader({
    st,
    getProps: () => handle.props,
    onSpecOpened: (userId, specId) => {
      personalizeOpen = false
      moreOpen = false
      personalizeOverlay = loadPersonalizeOverlay(userId, specId)
    },
    onRender,
  })
  const switchBranchPlant = (branchPlant: string) => {
    if (getController()?.switchBranchPlant(branchPlant)) {
      onRender()
    }
  }

  const resolveActiveOperatingContext = (): HostOperatingContext | undefined =>
    getController()?.getSnapshot().operatingContext ?? handle.props.operatingContext

  const trustConfigurationError = handle.props.trustConfigurationError
  if (trustConfigurationError !== undefined) {
    return () => renderTrustConfigurationError(trustConfigurationError, theme, toggleTheme)
  }

  return () => {
    const conn = resolveConnection()
    const e1 = conn.enterpriseOne
    if (e1 !== undefined && !st.catalogLoaded) {
      st.catalogLoaded = true
      handle.queueTask(() => void loadCatalog(e1))
    }
    const activeOperatingContext = resolveActiveOperatingContext()
    const isEmbedded = handle.props.embedded ?? readEmbedMode()
    if (isEmbedded && st.activeSpec !== undefined && e1 !== undefined) {
      return renderEmbeddedPlayer(
        st.activeSpec,
        e1,
        conn.isOfflineMock,
        theme,
        activeOperatingContext,
        switchBranchPlant,
        viewportTracker.current(),
        viewportTracker.measure,
        st.roles,
      )
    }
    const embeddedInJas = findHost() !== undefined
    const onPrint = st.activeSpec !== undefined ? () => window.print() : undefined

    return (
      <PageShell
        theme={theme}
        compact={embeddedInJas}
        dir={shellDir(e1)}
        accessibilityMode={e1?.user.accessibilityMode}
        header={
          <PageHeader
            title={st.activeSpec?.meta.title ?? 'Rondo Player'}
            subtitle={resolvePlayerHeaderSubtitle(st.activeSpec, e1)}
            detail={runningAppTouches(st)}
            version={buildVersion}
            user={e1 === undefined ? undefined : headerUser(e1.user, st.roles)}
            theme={theme}
            compact={embeddedInJas}
            onToggleTheme={toggleTheme}
            onPrint={onPrint}
          />
        }
      >
        {renderPlayerBody({
          conn,
          activeSpec: st.activeSpec,
          roles: st.roles,
          operatingContext: activeOperatingContext,
          viewport: viewportTracker.current(),
          measureViewport: viewportTracker.measure,
          onSwitchBranchPlant: switchBranchPlant,
          remixedId: st.remixedId,
          personalizeOpen,
          personalizeOverlay,
          moreOpen,
          onToggleMore: () => {
            moreOpen = !moreOpen
            onRender()
          },
          onTogglePersonalize: () => {
            personalizeOpen = !personalizeOpen
            onRender()
          },
          onChangePersonalize: (next) => {
            personalizeOverlay = next
            if (e1 !== undefined && st.activeSpec !== undefined) {
              savePersonalizeOverlay(e1.user.userId, st.activeSpec.meta.id, next)
            }
            onRender()
          },
          onResetPersonalize: () => {
            personalizeOverlay = { hiddenColumns: [] }
            if (e1 !== undefined && st.activeSpec !== undefined) {
              savePersonalizeOverlay(e1.user.userId, st.activeSpec.meta.id, personalizeOverlay)
            }
            onRender()
          },
          onBack: () => {
            st.activeSpec = undefined
            st.openError = undefined
            st.remixedId = undefined
            personalizeOpen = false
            onRender()
          },
          onRemix: (host, spec) => {
            const outcome = triggerRemixInStudio(host, spec)
            if (outcome === 'copied') {
              st.remixedId = spec.meta.id
              onRender()
            }
          },
          launcher: buildPlayerLauncherState({
            st,
            conn,
            e1,
            onRender,
            onLoadCatalog: (host) => void loadCatalog(host),
            onOpenEntry: (host, entry) => void openEntry(host, entry),
          }),
        })}
      </PageShell>
    )
  }
}

const stackGap = css({ display: 'grid', gap: '14px', minWidth: 0 })
const embedMain = css({
  padding: '10px 12px',
  background: color.page,
  color: color.text,
  minHeight: '100vh',
  boxSizing: 'border-box',
})
const backRow = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
/** The handheld More actions menu opens as its own row under the back button. */
const moreActions = css({ flex: '1 0 100%', display: 'flex', flexWrap: 'wrap', gap: '8px' })
const filterPanel = css({
  padding: '12px 16px',
  display: 'grid',
  gap: '10px',
})
const filterTopRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '12px 16px',
  alignItems: 'end',
  justifyContent: 'space-between',
})
const categoryBarRow = css({
  paddingTop: '10px',
  borderTop: `1px solid ${color.border}`,
})
const searchWrap = css({ flex: '1 1 260px', minWidth: '200px' })
const filterControls = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
})
const launcherGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(min(340px, 100%), 1fr))',
  gap: '14px',
})
const stackCard = css({
  padding: '16px',
  display: 'grid',
  gap: '10px',
  gridTemplateRows: 'auto 1fr auto',
  minWidth: 0,
  transition: 'border-color 140ms ease, box-shadow 140ms ease',
  '&:hover': {
    borderColor: color.brand,
    boxShadow: elevation.sm,
  },
})
const cardMetaRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  minWidth: 0,
})
const cardMetaLeft = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
  minWidth: 0,
})
const categoryPill = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  borderRadius: '999px',
  padding: '1px 8px',
  lineHeight: 1.5,
  whiteSpace: 'nowrap',
})
const recentPill = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.brand,
  background: color.brandTint,
  borderRadius: '999px',
  padding: '1px 8px',
  lineHeight: 1.5,
  whiteSpace: 'nowrap',
})
const cardBody = css({
  display: 'grid',
  gap: '4px',
  alignContent: 'start',
  minWidth: 0,
})
const cardTitle = css({
  margin: 0,
  fontSize: density.bodyFontSize,
  fontWeight: 600,
  color: color.text,
  lineHeight: 1.3,
})
const cardCopy = css({ margin: 0, fontSize: typeScale.sm, lineHeight: 1.45 })
const cardTouches = css({
  margin: '2px 0 0',
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  color: color.textSecondary,
  lineHeight: 1.4,
})
const cardFooter = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  paddingTop: '8px',
  borderTop: `1px solid ${color.border}`,
  // Phones: Open is the full-width action under Copy link.
  '@media (max-width: 639px)': { '& > button:last-child': { flex: '1 0 100%' } },
})
const personalizeBox = css({
  padding: '12px 14px',
  display: 'grid',
  gap: '10px',
  minWidth: 0,
})
const personalizeHead = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const personalizeCols = css({
  display: 'grid',
  gap: '6px',
})
const personalizeFieldLabel = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
})
const personalizeColRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '6px',
})
