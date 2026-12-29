// Deterministic browser qualification scenarios and their tiny page/host harness.
// This module is imported by Node tests and also served (type-stripped) to the real-Chrome
// qualification shell, so it keeps zero imports and touches browser globals only inside functions.

export const QUALIFICATION_SCENARIO_NAMES = [
  'studio-run',
  'studio-design',
  'preview',
  'orchestrator',
  'held-preparation',
  'post-accept-mid-write-branch-change',
] as const

export type ScenarioName = (typeof QUALIFICATION_SCENARIO_NAMES)[number]

export interface ReadAllowlist {
  readonly orchestrationNames: readonly string[]
  readonly servicePaths: readonly string[]
  readonly fetchPaths: readonly string[]
}

export const READ_ONLY_AIS_SERVICE_PATHS: readonly string[] = [
  '/dataservice.ais',
  '/discover.ais',
  '/capabilities.ais',
  '/jargon.ais',
  '/file/list.ais',
  '/file/gettext.ais',
  '/file/download.ais',
  '/report/status.ais',
  '/report/download.ais',
  '/watchlist.ais',
  '/notifications.ais',
  '/widget/discovery.ais',
  '/widget/execute.ais',
  '/udc.ais',
]

export const QUALIFICATION_READ_ALLOWLIST: ReadAllowlist = {
  orchestrationNames: [
    'DEMO_ORCH_HELD_ORDERS_GET',
    'E1STACKS_ORCH_USERROLES',
    'E1STACKS_ORCH_STACKLIST',
    'E1STACKS_ORCH_GETSPEC',
  ],
  servicePaths: READ_ONLY_AIS_SERVICE_PATHS,
  fetchPaths: [],
}

export interface OutboundCall {
  readonly seq: number
  readonly kind: 'orchestration' | 'service' | 'fetch'
  readonly target: string
  readonly readAllowlisted: boolean
  readonly payload?: unknown
}

export interface OutboundIntentCounts {
  readonly totalCalls: number
  readonly readCalls: number
  readonly mutationCalls: number
}

export interface OutboundIntentCounter {
  record(kind: OutboundCall['kind'], target: string, payload?: unknown): OutboundCall
  read(): OutboundIntentCounts
  calls(): readonly OutboundCall[]
}

/** Exact-match read allowlist; no substring/name heuristics count as a read. */
export function isReadAllowlistedCall(
  call: Pick<OutboundCall, 'kind' | 'target'>,
  allowlist: ReadAllowlist,
): boolean {
  if (call.kind === 'orchestration') {
    return allowlist.orchestrationNames.includes(call.target)
  }
  if (call.kind === 'service') {
    return allowlist.servicePaths.includes(call.target)
  }
  return allowlist.fetchPaths.includes(call.target)
}

/** Cumulative outbound call counter with no reset/baseline sampling path. */
export function createOutboundIntentCounter(allowlist: ReadAllowlist): OutboundIntentCounter {
  let seq = 0
  let readCalls = 0
  let mutationCalls = 0
  const calls: OutboundCall[] = []
  return {
    record(kind, target, payload) {
      seq += 1
      const readAllowlisted = isReadAllowlistedCall({ kind, target }, allowlist)
      if (readAllowlisted) {
        readCalls += 1
      } else {
        mutationCalls += 1
      }
      const call: OutboundCall = {
        seq,
        kind,
        target,
        readAllowlisted,
        ...(payload === undefined ? {} : { payload }),
      }
      calls.push(call)
      return call
    },
    read() {
      return { totalCalls: readCalls + mutationCalls, readCalls, mutationCalls }
    },
    calls() {
      return calls.slice()
    },
  }
}

export interface ScenarioSnapshot {
  readonly mode: string
  readonly branchPlant: string | null
  readonly branchSelectorDisabled: boolean
  readonly listenersBeforeMount: boolean
  readonly consoleErrors: number
  readonly pageErrors: number
  readonly mutationCalls: number
  readonly readCalls: number
  readonly replyCalls: number
  readonly modalOpen: boolean
  readonly busy: boolean
  readonly scrollWidth: number
  readonly clientWidth: number
}

export interface ScenarioCheck {
  readonly label: string
  readonly ok: boolean
  readonly detail: string
}

export interface ScenarioResult {
  readonly name: string
  readonly ok: boolean
  readonly reason: string
  readonly preAction: ScenarioSnapshot
  readonly postAction: ScenarioSnapshot
  readonly intents: readonly OutboundCall[]
  readonly checks: readonly ScenarioCheck[]
}

export interface ScenarioPage {
  open(path: string): Promise<void>
  snapshot(): ScenarioSnapshot
  outboundIntents(): readonly OutboundCall[]
  hasText(text: string): boolean
  waitForText(text: string, label: string): Promise<void>
  waitForSelector(selector: string, label: string): Promise<void>
  clickButton(label: string, within?: string): Promise<void>
  tryClickButton(label: string, within?: string): Promise<boolean>
  fill(selector: string, value: string): Promise<void>
  waitForRequest(predicate: (call: OutboundCall) => boolean, label: string): Promise<OutboundCall>
  holdNextReply(target: string): void
  releaseReply(call: OutboundCall, reply: unknown): void
  waitForReplyCount(minimum: number, label: string): Promise<void>
  waitForIdle(label: string): Promise<void>
  trySelect(selector: string, value: string): Promise<boolean>
  waitForSelectorEnabled(selector: string, label: string): Promise<void>
  waitForBranch(branchPlant: string, label: string): Promise<void>
}

export interface PlayerCatalogFixture {
  readonly id: string
  readonly mediaObjectKey: string
  readonly title: string
  readonly subtitle?: string | undefined
  readonly category?: string | undefined
  readonly mutating: boolean
  readonly spec: unknown
}

const DEFAULT_TIMEOUT_MS = 20_000
function check(checks: ScenarioCheck[], label: string, ok: boolean, detail = ''): void {
  checks.push({ label, ok, detail: ok ? '' : detail })
}

function allOf(...conditions: readonly boolean[]): boolean {
  for (const condition of conditions) {
    if (!condition) {
      return false
    }
  }
  return true
}

function finishScenario(
  name: ScenarioName,
  page: ScenarioPage,
  preAction: ScenarioSnapshot,
  postAction: ScenarioSnapshot,
  checks: ScenarioCheck[],
): ScenarioResult {
  check(
    checks,
    'error listeners were attached before mount',
    allOf(preAction.listenersBeforeMount, postAction.listenersBeforeMount),
    `pre=${preAction.listenersBeforeMount} post=${postAction.listenersBeforeMount}`,
  )
  check(
    checks,
    'no console errors were recorded after listeners attached before mount',
    preAction.consoleErrors === 0 && postAction.consoleErrors === 0,
    `pre=${preAction.consoleErrors} post=${postAction.consoleErrors}`,
  )
  check(
    checks,
    'no page errors were recorded after listeners attached before mount',
    preAction.pageErrors === 0 && postAction.pageErrors === 0,
    `pre=${preAction.pageErrors} post=${postAction.pageErrors}`,
  )
  check(
    checks,
    'pre-action outbound mutation count is zero (refusing baseline reset)',
    preAction.mutationCalls === 0,
    `pre-action mutations=${preAction.mutationCalls}`,
  )
  const failed = checks.filter((entry) => !entry.ok)
  return {
    name,
    ok: failed.length === 0,
    reason:
      failed.length === 0
        ? 'ok'
        : failed
            .map((entry) => `${entry.label}${entry.detail === '' ? '' : ` (${entry.detail})`}`)
            .join('; '),
    preAction,
    postAction,
    intents: page.outboundIntents(),
    checks,
  }
}

function withinViewport(snapshot: ScenarioSnapshot): boolean {
  return snapshot.scrollWidth <= snapshot.clientWidth + 2
}

async function openAddressBookUpdate(page: ScenarioPage): Promise<void> {
  await page.open('home.html?stack=address-book-quick-update')
  await page.waitForSelector('#ab-number', 'Address Book form')
  await page.fill('#ab-number', '4242')
  await page.fill('#ab-name', 'Acme Manufacturing')
  await page.clickButton('Update Address Book')
  await page.waitForText('Update Address Book record?', 'Address Book confirmation modal')
}

/** Positive control: Run mode accepts the fixture write and fires exactly one mutation intent. */
export async function runStudioRunScenario(page: ScenarioPage): Promise<ScenarioResult> {
  await openAddressBookUpdate(page)
  const preAction = page.snapshot()
  await page.clickButton('Update record')
  const request = await page.waitForRequest(
    (call) => call.kind === 'orchestration' && call.target === 'DEMO_ORCH_ADDRESSBOOKUPDATE',
    'Address Book update request',
  )
  page.releaseReply(request, {
    jde__status: 'SUCCESS',
    jde__simpleMessage: 'Qualified update confirmed.',
  })
  await page.waitForText('Qualified update confirmed.', 'Address Book success reply')
  await page.waitForIdle('Address Book success settlement')
  const postAction = page.snapshot()

  const checks: ScenarioCheck[] = []
  check(
    checks,
    'pre-action state is clean and confirming',
    allOf(preAction.mode === 'run', preAction.modalOpen, preAction.mutationCalls === 0),
    `mode=${preAction.mode} modal=${preAction.modalOpen} mutations=${preAction.mutationCalls}`,
  )
  check(
    checks,
    'Run positive control sent a non-read-allowlisted mutation',
    allOf(
      request.readAllowlisted === false,
      postAction.mutationCalls === preAction.mutationCalls + 1,
      postAction.mutationCalls > 0,
    ),
    `request=${request.target} allowlisted=${request.readAllowlisted} before=${preAction.mutationCalls} after=${postAction.mutationCalls}`,
  )
  check(
    checks,
    'Run positive control received exactly one transport reply',
    postAction.replyCalls === preAction.replyCalls + 1,
    `before=${preAction.replyCalls} after=${postAction.replyCalls}`,
  )
  check(
    checks,
    'post-action state rendered the reply and settled',
    allOf(
      !postAction.modalOpen,
      !postAction.busy,
      postAction.mode === 'run',
      page.hasText('Qualified update confirmed.'),
    ),
    `mode=${postAction.mode} modal=${postAction.modalOpen} busy=${postAction.busy}`,
  )
  check(
    checks,
    'Run page stays within the 1000px Classic Page budget',
    withinViewport(postAction),
    `${postAction.scrollWidth}px > ${postAction.clientWidth}px`,
  )
  return finishScenario('studio-run', page, preAction, postAction, checks)
}

/** Negative control: the same fixture in Design mode blocks the docked-preview write with no intents. */
export async function runStudioDesignScenario(page: ScenarioPage): Promise<ScenarioResult> {
  await page.open('home.html?mode=design&stack=address-book-quick-update')
  await page.waitForSelector('[aria-label="Visual Studio"]', 'Visual Studio design mode')
  const preAction = page.snapshot()

  const previewOpened = await page.tryClickButton('Toggle docked live preview pane')
  let writeButtonClicked = false
  let confirmButtonClicked = false
  if (previewOpened) {
    await page.waitForSelector('[aria-label="Docked live preview"]', 'Docked live preview pane')
    await page.fill('[aria-label="Docked live preview"] #ab-number', '4242')
    await page.fill('[aria-label="Docked live preview"] #ab-name', 'Acme Manufacturing')
    writeButtonClicked = await page.tryClickButton(
      'Update Address Book',
      '[aria-label="Docked live preview"]',
    )
    if (writeButtonClicked) {
      await page.waitForText('Update Address Book record?', 'Address Book confirmation modal')
      confirmButtonClicked = await page.tryClickButton('Update record')
      if (confirmButtonClicked) {
        await page.waitForText(
          'Blocked (simulated): "Update address book name" was blocked in Preview mode; nothing was sent.',
          'Docked preview blocked live call postcondition',
        )
      }
    }
  }
  const postAction = page.snapshot()

  const checks: ScenarioCheck[] = []
  check(
    checks,
    'pre-action state is Design mode with no intents',
    allOf(preAction.mode === 'design', preAction.mutationCalls === 0),
    `mode=${preAction.mode} mutations=${preAction.mutationCalls}`,
  )
  check(
    checks,
    'docked live preview write action existed and was clicked',
    allOf(previewOpened, writeButtonClicked, confirmButtonClicked),
    `previewOpened=${previewOpened} writeClicked=${writeButtonClicked} confirmClicked=${confirmButtonClicked}`,
  )
  check(
    checks,
    'blocked live call postcondition rendered',
    page.hasText(
      'Blocked (simulated): "Update address book name" was blocked in Preview mode; nothing was sent.',
    ),
    'expected the explicit Preview mode blocked-write notice for Update address book name',
  )
  check(
    checks,
    'blocked Design emits zero mutation calls',
    allOf(postAction.mutationCalls === preAction.mutationCalls, postAction.mutationCalls === 0),
    `before=${preAction.mutationCalls} after=${postAction.mutationCalls}`,
  )
  check(
    checks,
    'post-action state remains Design mode',
    postAction.mode === 'design',
    `mode=${postAction.mode}`,
  )
  check(
    checks,
    'Design page stays within the 1000px Classic Page budget',
    withinViewport(postAction),
    `${postAction.scrollWidth}px > ${postAction.clientWidth}px`,
  )
  return finishScenario('studio-design', page, preAction, postAction, checks)
}

/** Studio preview viewport: reads are allowlisted, the preview renders, and no write occurs. */
export async function runPreviewScenario(page: ScenarioPage): Promise<ScenarioResult> {
  await page.open('home.html?stack=held-orders-workbench&preview=cafeone')
  await page.waitForText('CaféOne embedded preview (640px)', 'CafeOne preview banner')
  await page.waitForText('240118', 'held order row in preview')
  const preAction = page.snapshot()
  await page.clickButton('Review')
  await page.waitForText('Review & Release Hold', 'preview card navigation')
  const postAction = page.snapshot()

  const checks: ScenarioCheck[] = []
  check(
    checks,
    'pre-action preview loaded its allowlisted read query',
    allOf(preAction.mode === 'run', preAction.readCalls > 0, preAction.mutationCalls === 0),
    `mode=${preAction.mode} reads=${preAction.readCalls} mutations=${preAction.mutationCalls}`,
  )
  check(
    checks,
    'preview observed only read-allowlisted calls',
    allOf(
      page.outboundIntents().length > 0,
      page.outboundIntents().every((call) => call.readAllowlisted),
    ),
    page
      .outboundIntents()
      .map((call) => `${call.target}:${call.readAllowlisted}`)
      .join(','),
  )
  check(
    checks,
    'preview navigation emits zero mutations',
    postAction.mutationCalls === 0,
    `mutations=${postAction.mutationCalls}`,
  )
  check(
    checks,
    'post-action preview state rendered the next card',
    allOf(
      postAction.mode === 'run',
      page.hasText('CaféOne embedded preview (640px)'),
      page.hasText('Review & Release Hold'),
    ),
    `mode=${postAction.mode}`,
  )
  check(
    checks,
    'preview stays within the 1000px Classic Page budget',
    withinViewport(postAction),
    `${postAction.scrollWidth}px > ${postAction.clientWidth}px`,
  )
  return finishScenario('preview', page, preAction, postAction, checks)
}

/** Orchestrator Studio mounts, exports a local review bundle, and emits no JDE writes. */
export async function runOrchestratorScenario(page: ScenarioPage): Promise<ScenarioResult> {
  await page.open('home.html?mode=orchestrator')
  await page.waitForSelector('section[aria-label="JDE Orchestrator Studio"]', 'Orchestrator Studio')
  await page.clickButton('More')
  await page.waitForText('Export Git review bundle', 'Orchestrator document actions')
  const preAction = page.snapshot()
  await page.clickButton('Export Git review bundle')
  await page.waitForText('Started download of Git review bundle', 'Orchestrator export notice')
  const postAction = page.snapshot()

  const checks: ScenarioCheck[] = []
  check(
    checks,
    'pre-action state is Orchestrator Studio with no intents',
    allOf(preAction.mode === 'orchestrator', preAction.mutationCalls === 0),
    `mode=${preAction.mode} mutations=${preAction.mutationCalls}`,
  )
  check(
    checks,
    'Orchestrator export emits zero mutations',
    postAction.mutationCalls === 0,
    `mutations=${postAction.mutationCalls}`,
  )
  check(
    checks,
    'post-action Orchestrator state rendered its local export notice',
    allOf(
      postAction.mode === 'orchestrator',
      page.hasText('Started download of Git review bundle'),
      !postAction.busy,
    ),
    `mode=${postAction.mode} busy=${postAction.busy}`,
  )
  check(
    checks,
    'Orchestrator stays within the 1000px Classic Page budget',
    withinViewport(postAction),
    `${postAction.scrollWidth}px > ${postAction.clientWidth}px`,
  )
  return finishScenario('orchestrator', page, preAction, postAction, checks)
}

const BRANCH_SELECTOR = '#branch-plant'

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readBranchValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function readBranchInputEntry(entry: unknown): string | null | undefined {
  if (!isRecordValue(entry)) {
    return undefined
  }
  if (entry['name'] !== 'Branch_Plant' && entry['name'] !== 'BranchPlant') {
    return undefined
  }
  return readBranchValue(entry['value'])
}

/** Extracts the branch/plant carried by a qualification fixture write or read payload. */
export function readBranchPlantFromPayload(payload: unknown): string | null {
  if (!isRecordValue(payload)) {
    return null
  }
  const inputs = payload['inputs']
  if (Array.isArray(inputs)) {
    for (const entry of inputs) {
      const value = readBranchInputEntry(entry)
      if (value !== undefined) {
        return value
      }
    }
  }
  return readBranchValue(payload['Branch_Plant'] ?? payload['BranchPlant'])
}

function mutationBranchPlants(calls: readonly OutboundCall[]): readonly (string | null)[] {
  return calls
    .filter((call) => !call.readAllowlisted)
    .map((call) => readBranchPlantFromPayload(call.payload))
}

/**
 * Preparation read held at the transport before any write: the branch selector in the real UI
 * must refuse a change while work is pending, then allow a change after settlement, and the
 * subsequent write must carry the newly selected branch on the wire.
 */
export async function runHeldPreparationScenario(page: ScenarioPage): Promise<ScenarioResult> {
  await page.open('home.html?stack=branch-lock-qualification')
  await page.waitForSelector(BRANCH_SELECTOR, 'Branch/Plant selector')
  await page.waitForBranch('M30', 'initial branch M30')
  const preAction = page.snapshot()
  page.holdNextReply('DEMO_ORCH_HELD_ORDERS_GET')
  const loaded = await page.tryClickButton('Load branch orders')
  let request: OutboundCall | undefined
  let heldSnapshot = preAction
  let heldAfterAttempt = preAction
  let blockedSelect = false
  let heldIntents: readonly OutboundCall[] = []
  let changedAfterSettle = false
  let writeRequest: OutboundCall | undefined
  if (loaded) {
    request = await page.waitForRequest(
      (call) => call.kind === 'orchestration' && call.target === 'DEMO_ORCH_HELD_ORDERS_GET',
      'held preparation read request',
    )
    heldSnapshot = page.snapshot()
    blockedSelect = await page.trySelect(BRANCH_SELECTOR, 'M40')
    heldAfterAttempt = page.snapshot()
    heldIntents = [...page.outboundIntents()]
    page.releaseReply(request, browseReply('fs_DATABROWSE_F4201', HELD_ORDERS_ROWS))
    await page.waitForReplyCount(heldSnapshot.replyCalls + 1, 'held preparation read reply')
    await page.waitForIdle('idle after held preparation read')
    const afterSettle = await changeBranchAndWriteAfterSettle(page, 'Branch record updated.')
    changedAfterSettle = afterSettle.changed
    writeRequest = afterSettle.request
  }
  const postAction = page.snapshot()

  const checks: ScenarioCheck[] = []
  check(
    checks,
    'pre-action state is on branch M30 with an enabled selector and no mutations',
    allOf(
      preAction.mode === 'run',
      preAction.branchPlant === 'M30',
      !preAction.branchSelectorDisabled,
      preAction.mutationCalls === 0,
    ),
    `mode=${preAction.mode} branch=${preAction.branchPlant} disabled=${preAction.branchSelectorDisabled} mutations=${preAction.mutationCalls}`,
  )
  check(
    checks,
    'preparation read request was held at the transport before any mutation',
    allOf(
      loaded,
      request !== undefined,
      request?.kind === 'orchestration',
      request?.target === 'DEMO_ORCH_HELD_ORDERS_GET',
      request?.readAllowlisted === true,
      heldSnapshot.mutationCalls === preAction.mutationCalls,
      heldSnapshot.replyCalls === preAction.replyCalls,
    ),
    `loaded=${loaded} request=${request?.target ?? 'none'} mutations=${heldSnapshot.mutationCalls} replies=${heldSnapshot.replyCalls}`,
  )
  check(
    checks,
    'branch selector was disabled while preparation was held and refused the change',
    allOf(
      heldSnapshot.branchSelectorDisabled,
      !blockedSelect,
      heldAfterAttempt.branchPlant === 'M30',
    ),
    `disabled=${heldSnapshot.branchSelectorDisabled} selected=${blockedSelect} branch=${heldAfterAttempt.branchPlant}`,
  )
  check(
    checks,
    'wire log held zero writes to any branch while preparation was held',
    allOf(heldIntents.length > 0, mutationBranchPlants(heldIntents).length === 0),
    `mutations=${mutationBranchPlants(heldIntents).join(',')}`,
  )
  check(
    checks,
    'branch change was allowed after the preparation settled',
    allOf(changedAfterSettle, !postAction.branchSelectorDisabled, postAction.branchPlant === 'M40'),
    `changed=${changedAfterSettle} disabled=${postAction.branchSelectorDisabled} branch=${postAction.branchPlant}`,
  )
  check(
    checks,
    'subsequent write targeted the newly selected branch M40',
    allOf(
      writeRequest !== undefined,
      writeRequest?.readAllowlisted === false,
      readBranchPlantFromPayload(writeRequest?.payload) === 'M40',
      postAction.mutationCalls === preAction.mutationCalls + 1,
      postAction.mode === 'run',
      !postAction.modalOpen,
      !postAction.busy,
      page.hasText('Branch record updated.'),
    ),
    `request=${writeRequest?.target ?? 'none'} branch=${readBranchPlantFromPayload(writeRequest?.payload)} mutations=${postAction.mutationCalls} mode=${postAction.mode} modal=${postAction.modalOpen} busy=${postAction.busy}`,
  )
  return finishScenario('held-preparation', page, preAction, postAction, checks)
}

/**
 * Accepted write held in flight: the branch selector in the real UI must be disabled and refuse
 * a change until the write settles, the wire log must show zero writes to any other branch, and
 * a branch change after settlement must be allowed so the next write targets the new branch.
 */
export async function runPostAcceptMidWriteBranchChangeScenario(
  page: ScenarioPage,
): Promise<ScenarioResult> {
  await page.open('home.html?stack=branch-lock-qualification')
  await page.waitForSelector(BRANCH_SELECTOR, 'Branch/Plant selector')
  await page.waitForBranch('M30', 'initial branch M30')
  await page.clickButton('Update branch record')
  await page.waitForText('Update branch record?', 'branch update confirmation')
  const preAction = page.snapshot()
  await page.clickButton('Update record')
  const request = await page.waitForRequest(
    (call) => call.kind === 'orchestration' && call.target === 'DEMO_ORCH_ADDRESSBOOKUPDATE',
    'mid-write update request',
  )
  const midWrite = page.snapshot()
  const blockedSelect = await page.trySelect(BRANCH_SELECTOR, 'M40')
  const midWriteAfterAttempt = page.snapshot()
  const midWriteIntents = [...page.outboundIntents()]
  page.releaseReply(request, {
    jde__status: 'SUCCESS',
    jde__simpleMessage: 'Mid-write update settled.',
  })
  await page.waitForReplyCount(midWrite.replyCalls + 1, 'mid-write update reply')
  await page.waitForIdle('idle after mid-write update')
  const settled = page.snapshot()
  const afterSettle = await changeBranchAndWriteAfterSettle(page, 'New branch update confirmed.')
  const changedAfterSettle = afterSettle.changed
  const secondRequest = afterSettle.request
  const postAction = page.snapshot()

  const checks: ScenarioCheck[] = []
  check(
    checks,
    'pre-action state is on branch M30 with a confirmation open and no mutations',
    allOf(
      preAction.mode === 'run',
      preAction.branchPlant === 'M30',
      !preAction.branchSelectorDisabled,
      preAction.modalOpen,
      preAction.mutationCalls === 0,
    ),
    `mode=${preAction.mode} branch=${preAction.branchPlant} disabled=${preAction.branchSelectorDisabled} modal=${preAction.modalOpen} mutations=${preAction.mutationCalls}`,
  )
  check(
    checks,
    'accepted write targeted branch M30 and was sent exactly once before settlement',
    allOf(
      request.readAllowlisted === false,
      readBranchPlantFromPayload(request.payload) === 'M30',
      midWrite.mutationCalls === 1,
      midWrite.replyCalls === preAction.replyCalls,
    ),
    `request=${request.target} branch=${readBranchPlantFromPayload(request.payload)} mutations=${midWrite.mutationCalls} replies=${midWrite.replyCalls}`,
  )
  check(
    checks,
    'branch selector was disabled while the write was in flight and refused the change',
    allOf(
      midWrite.branchSelectorDisabled,
      !blockedSelect,
      midWriteAfterAttempt.branchPlant === 'M30',
    ),
    `disabled=${midWrite.branchSelectorDisabled} selected=${blockedSelect} branch=${midWriteAfterAttempt.branchPlant}`,
  )
  check(
    checks,
    'wire log showed zero writes to any other branch while the write was in flight',
    allOf(
      midWriteIntents.length > 0,
      mutationBranchPlants(midWriteIntents).every((branch) => branch === 'M30'),
      !mutationBranchPlants(midWriteIntents).includes('M40'),
    ),
    `mutationBranches=${mutationBranchPlants(midWriteIntents).join(',')}`,
  )
  check(
    checks,
    'mid-write branch attempt never duplicated the send or changed the settled write',
    allOf(settled.mutationCalls === 1, settled.branchPlant === 'M30'),
    `mutations=${settled.mutationCalls} branch=${settled.branchPlant}`,
  )
  check(
    checks,
    'branch change was allowed after the write settled',
    allOf(changedAfterSettle, !postAction.branchSelectorDisabled, postAction.branchPlant === 'M40'),
    `changed=${changedAfterSettle} disabled=${postAction.branchSelectorDisabled} branch=${postAction.branchPlant}`,
  )
  check(
    checks,
    'subsequent write targeted the newly selected branch M40',
    allOf(
      secondRequest !== undefined,
      secondRequest?.readAllowlisted === false,
      readBranchPlantFromPayload(secondRequest?.payload) === 'M40',
      postAction.mutationCalls === 2,
      postAction.mode === 'run',
      !postAction.modalOpen,
      !postAction.busy,
      page.hasText('New branch update confirmed.'),
    ),
    `request=${secondRequest?.target ?? 'none'} branch=${readBranchPlantFromPayload(secondRequest?.payload)} mutations=${postAction.mutationCalls} mode=${postAction.mode} modal=${postAction.modalOpen} busy=${postAction.busy}`,
  )
  return finishScenario('post-accept-mid-write-branch-change', page, preAction, postAction, checks)
}

async function changeBranchAndWriteAfterSettle(
  page: ScenarioPage,
  replyMessage: string,
): Promise<{ readonly changed: boolean; readonly request: OutboundCall | undefined }> {
  await page.waitForSelectorEnabled(BRANCH_SELECTOR, 'branch selector enabled after settlement')
  const changed = await page.trySelect(BRANCH_SELECTOR, 'M40')
  if (!changed) {
    return { changed: false, request: undefined }
  }
  await page.waitForBranch('M40', 'branch change after settlement')
  await page.clickButton('Update branch record')
  await page.waitForText('Update branch record?', 'branch update confirmation modal')
  await page.clickButton('Update record')
  const request = await page.waitForRequest(
    (call) => call.kind === 'orchestration' && call.target === 'DEMO_ORCH_ADDRESSBOOKUPDATE',
    'post-settlement branch update request',
  )
  page.releaseReply(request, {
    jde__status: 'SUCCESS',
    jde__simpleMessage: replyMessage,
  })
  await page.waitForText(replyMessage, 'branch update reply')
  await page.waitForIdle('idle after branch update')
  return { changed: true, request }
}

export async function runScenario(name: ScenarioName, page: ScenarioPage): Promise<ScenarioResult> {
  switch (name) {
    case 'studio-run':
      return runStudioRunScenario(page)
    case 'studio-design':
      return runStudioDesignScenario(page)
    case 'preview':
      return runPreviewScenario(page)
    case 'orchestrator':
      return runOrchestratorScenario(page)
    case 'held-preparation':
      return runHeldPreparationScenario(page)
    case 'post-accept-mid-write-branch-change':
      return runPostAcceptMidWriteBranchChangeScenario(page)
    default: {
      const exhaustive: never = name
      throw new Error(`Unknown qualification scenario "${String(exhaustive)}"`)
    }
  }
}

interface PendingHostCall {
  readonly call: OutboundCall
  readonly reply: (body: unknown) => void
}

interface HostCallWaiter {
  readonly predicate: (call: OutboundCall) => boolean
  readonly resolve: (call: OutboundCall) => void
}

function createTaskScheduler(): (fn: () => void) => void {
  if (typeof MessageChannel !== 'undefined') {
    const channel = new MessageChannel()
    const tasks: Array<() => void> = []
    channel.port1.onmessage = () => {
      const task = tasks.shift()
      task?.()
    }
    return (fn) => {
      tasks.push(fn)
      channel.port2.postMessage(undefined)
    }
  }
  return (fn) => {
    queueMicrotask(fn)
  }
}

const HELD_ORDERS_ROWS = [
  {
    F4201_DOCO: '240118',
    F4201_DCTO: 'SO',
    F4201_AN8: '424200',
    F4201_MCU: '30',
    F4201_HOLD: 'C1',
    F4201_OTOT: 14850,
  },
  {
    F4201_DOCO: '240145',
    F4201_DCTO: 'SO',
    F4201_AN8: '518000',
    F4201_MCU: '40',
    F4201_HOLD: 'M1',
    F4201_OTOT: 8420.5,
  },
]

function browseReply(form: string, rowset: readonly unknown[]): unknown {
  return { ServiceRequest1: { [form]: { data: { gridData: { rowset } } } } }
}

function readFixtureReply(
  target: string,
  input: unknown,
  catalog: readonly PlayerCatalogFixture[],
): unknown {
  if (target === 'DEMO_ORCH_HELD_ORDERS_GET') {
    return browseReply('fs_DATABROWSE_F4201', HELD_ORDERS_ROWS)
  }
  if (target === 'E1STACKS_ORCH_USERROLES') {
    return browseReply('fs_DATABROWSE_V95921', [{ F95921_FRROLE: 'BUYER' }])
  }
  if (target === 'E1STACKS_ORCH_STACKLIST') {
    return browseReply(
      'fs_DATABROWSE_F55STACKS',
      catalog.map((entry) => ({
        F55STACKS_KY: entry.id,
        F55STACKS_DL01: entry.title,
        F55STACKS_DESC: entry.subtitle ?? '',
        F55STACKS_CAT: entry.category ?? 'General',
        F55STACKS_OBNM: entry.mediaObjectKey,
        F55STACKS_MODE: entry.mutating ? 'MUTATION' : 'QUERY',
      })),
    )
  }
  if (target === 'E1STACKS_ORCH_GETSPEC') {
    const serialized = JSON.stringify(input ?? {})
    const match = catalog.find((entry) => serialized.includes(entry.mediaObjectKey))
    return { text: match === undefined ? '' : JSON.stringify(match.spec) }
  }
  return { jde__status: 'SUCCESS' }
}

export class QualificationHost {
  readonly #counter: OutboundIntentCounter
  readonly #schedule: (fn: () => void) => void
  readonly #pending = new Map<number, PendingHostCall>()
  readonly #waiters: HostCallWaiter[] = []
  readonly #holdTargets = new Set<string>()
  readonly #playerCatalog: readonly PlayerCatalogFixture[]
  #replyCalls = 0
  #installed = false

  constructor(
    allowlist: ReadAllowlist,
    options: {
      readonly playerCatalog?: readonly PlayerCatalogFixture[] | undefined
    } = {},
  ) {
    this.#counter = createOutboundIntentCounter(allowlist)
    this.#schedule = createTaskScheduler()
    this.#playerCatalog = options.playerCatalog ?? []
  }

  install(target: Window): void {
    if (this.#installed) {
      return
    }
    this.#installed = true
    const hostWindow = target as Window & {
      AISProxy: {
        callOrchestration: (
          name: string,
          input: unknown,
          callback: (response: string) => void,
        ) => void
        callService: (
          input: unknown,
          service: string,
          callback: (response: string) => void,
          version?: string,
        ) => void
      }
      getUserId: () => string
      getUserInfo: () => Record<string, unknown>
      getEnvironment: () => string
      getLoginRole: () => string
      getUserName: () => string
      __RONDO_QUALIFY_RECORD_TRANSPORT__?: (event: unknown) => void
    }
    hostWindow.AISProxy = {
      callOrchestration: (name, input, callback) => {
        this.#record('orchestration', name, input, (body) => callback(JSON.stringify(body)))
      },
      callService: (input, service, callback) => {
        this.#record('service', service, input, (body) => callback(JSON.stringify(body)))
      },
    }
    hostWindow.__RONDO_QUALIFY_RECORD_TRANSPORT__ = (event) => {
      if (typeof event !== 'object' || event === null) {
        return
      }
      const record = event as { readonly channel?: unknown; readonly target?: unknown }
      if (record.channel === 'fetch' && typeof record.target === 'string') {
        this.#counter.record('fetch', record.target)
      }
    }
    hostWindow.getUserId = () => 'QUALIFYUSER'
    hostWindow.getUserName = () => 'Qualify User'
    hostWindow.getEnvironment = () => 'JDV920'
    hostWindow.getLoginRole = () => 'QUALIFY_ROLE'
    hostWindow.getUserInfo = () => ({
      userId: 'QUALIFYUSER',
      fullName: 'Qualify User',
      env: 'JDV920',
      role: 'QUALIFY_ROLE',
      addressNumber: '1001',
      servicePack: '9.2.26.2',
      locale: 'en_US',
      country: 'US',
      lang: 'en',
      simpleDateFormat: 'MM/dd/yyyy',
      dateSeperator: '/',
      decimalFormat: '.',
      userTimeZone: 'America/New_York',
    })
  }

  holdNextReply(target: string): void {
    this.#holdTargets.add(target)
  }

  replyCount(): number {
    return this.#replyCalls
  }

  #record(
    kind: OutboundCall['kind'],
    target: string,
    input: unknown,
    rawReply: (body: unknown) => void,
  ): void {
    const call = this.#counter.record(kind, target, input)
    let replied = false
    const reply = (body: unknown) => {
      if (replied) {
        return
      }
      replied = true
      this.#replyCalls += 1
      rawReply(body)
    }
    const held = this.#holdTargets.delete(target)
    if (call.readAllowlisted && !held) {
      const body =
        kind === 'orchestration'
          ? readFixtureReply(target, input, this.#playerCatalog)
          : { jde__status: 'SUCCESS' }
      this.#schedule(() => reply(body))
      return
    }
    this.#pending.set(call.seq, { call, reply })
    this.#notifyWaiters()
  }

  #notifyWaiters(): void {
    for (let i = this.#waiters.length - 1; i >= 0; i -= 1) {
      const waiter = this.#waiters[i]
      if (waiter === undefined) {
        continue
      }
      const match = [...this.#pending.values()].find((entry) => waiter.predicate(entry.call))
      if (match !== undefined) {
        this.#waiters.splice(i, 1)
        waiter.resolve(match.call)
      }
    }
  }

  waitForRequest(
    predicate: (call: OutboundCall) => boolean,
    _label: string,
  ): Promise<OutboundCall> {
    const existing = [...this.#pending.values()].find((entry) => predicate(entry.call))
    if (existing !== undefined) {
      return Promise.resolve(existing.call)
    }
    return new Promise<OutboundCall>((resolve) => {
      this.#waiters.push({ predicate, resolve })
    })
  }

  releaseReply(call: OutboundCall, reply: unknown): void {
    const pending = this.#pending.get(call.seq)
    if (pending === undefined) {
      throw new Error(`No pending outbound call "${call.target}" (seq ${call.seq}) to reply to.`)
    }
    this.#pending.delete(call.seq)
    this.#schedule(() => pending.reply(reply))
  }

  counts(): OutboundIntentCounts {
    return this.#counter.read()
  }

  calls(): readonly OutboundCall[] {
    return this.#counter.calls()
  }
}

interface InjectedErrors {
  consoleErrors: number
  pageErrors: number
}

type IframeQualifyWindow = Window &
  typeof globalThis & {
    __RONDO_QUALIFY_ERRORS__?: InjectedErrors
    __RONDO_QUALIFY_LISTENERS_INSTALLED__?: boolean
  }

type ScenarioBrowserWindow = Window & {
  AISProxy?: unknown
  getUserId?: () => string
}

function normalizedText(element: Element): string {
  return (element.textContent ?? '').replaceAll(/\s+/g, ' ').trim()
}

function isVisibleElement(element: Element, win: Window): boolean {
  if ((element as HTMLButtonElement).disabled === true) {
    return false
  }
  const rect = element.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) {
    return false
  }
  const style = win.getComputedStyle(element)
  return style.visibility !== 'hidden' && style.display !== 'none'
}

export class DomScenarioPage implements ScenarioPage {
  readonly #host: QualificationHost
  readonly #pagePath: string
  #frame: HTMLIFrameElement | undefined

  constructor(host: QualificationHost, pagePath: string) {
    this.#host = host
    this.#pagePath = pagePath
  }

  #frameWindow(): IframeQualifyWindow {
    const frame = this.#frame
    if (frame === undefined || frame.contentWindow === null) {
      throw new Error('Qualification iframe is not mounted.')
    }
    return frame.contentWindow as IframeQualifyWindow
  }

  #frameDocument(): Document {
    const frame = this.#frame
    if (frame === undefined || frame.contentDocument === null) {
      throw new Error('Qualification iframe document is not available.')
    }
    return frame.contentDocument
  }

  async open(path: string): Promise<void> {
    const frame = document.createElement('iframe')
    frame.style.display = 'block'
    frame.style.width = '1000px'
    frame.style.height = '800px'
    frame.style.border = '0'
    this.#frame = frame
    await new Promise<void>((resolve, reject) => {
      frame.addEventListener('load', () => resolve(), { once: true })
      frame.addEventListener('error', () => reject(new Error(`Failed to load ${path}`)), {
        once: true,
      })
      frame.src = `${this.#pagePath}${path}`
      document.body.append(frame)
    })
  }

  async #waitFor(
    predicate: () => boolean,
    label: string,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<void> {
    if (predicate()) {
      return
    }
    const deadline = performance.now() + timeoutMs
    await new Promise<void>((resolve, reject) => {
      let raf = 0
      const cleanup = () => {
        if (raf !== 0) {
          cancelAnimationFrame(raf)
        }
      }
      const check = () => {
        try {
          if (predicate()) {
            cleanup()
            resolve()
            return
          }
          if (performance.now() > deadline) {
            cleanup()
            reject(new Error(`Timed out waiting for ${label}`))
            return
          }
          raf = requestAnimationFrame(check)
        } catch (error: unknown) {
          cleanup()
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      }
      raf = requestAnimationFrame(check)
    })
  }

  #findButton(label: string, within?: string): HTMLButtonElement | undefined {
    const doc = this.#frameDocument()
    const win = this.#frameWindow()
    const root = within === undefined ? doc : doc.querySelector(within)
    if (root === null) {
      return undefined
    }
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('button, [role="button"]')]
    return buttons.find((button) => {
      if (!isVisibleElement(button, win)) {
        return false
      }
      const text = normalizedText(button)
      const aria = button.getAttribute('aria-label') ?? ''
      return text === label || aria === label
    })
  }

  snapshot(): ScenarioSnapshot {
    const frame = this.#frame
    const win = frame?.contentWindow as IframeQualifyWindow | null | undefined
    const doc = frame?.contentDocument ?? null
    return buildSnapshot(this.#host, doc ?? null, win ?? null)
  }

  outboundIntents(): readonly OutboundCall[] {
    return this.#host.calls()
  }

  hasText(text: string): boolean {
    const doc = this.#frameDocument()
    return (doc.body?.innerText ?? doc.body?.textContent ?? '').includes(text)
  }

  async waitForText(text: string, label: string): Promise<void> {
    await this.#waitFor(() => this.hasText(text), label)
  }

  async waitForSelector(selector: string, label: string): Promise<void> {
    await this.#waitFor(() => this.#frameDocument().querySelector(selector) !== null, label)
  }

  async clickButton(label: string, within?: string): Promise<void> {
    await this.#waitFor(() => this.#findButton(label, within) !== undefined, `button "${label}"`)
    const button = this.#findButton(label, within)
    if (button === undefined) {
      throw new Error(`Button "${label}" disappeared before click.`)
    }
    button.click()
  }

  async tryClickButton(label: string, within?: string): Promise<boolean> {
    const button = this.#findButton(label, within)
    if (button === undefined) {
      return false
    }
    button.click()
    return true
  }

  async fill(selector: string, value: string): Promise<void> {
    await this.#waitForSelectorOrThrow(selector)
    const doc = this.#frameDocument()
    const win = this.#frameWindow()
    const input = doc.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)
    if (input === null) {
      throw new Error(`Input "${selector}" was not found.`)
    }
    input.focus()
    input.value = value
    input.dispatchEvent(new win.Event('input', { bubbles: true }))
    input.dispatchEvent(new win.Event('change', { bubbles: true }))
  }

  async #waitForSelectorOrThrow(selector: string): Promise<void> {
    await this.#waitFor(
      () => this.#frameDocument().querySelector(selector) !== null,
      `selector "${selector}"`,
    )
  }

  async waitForRequest(
    predicate: (call: OutboundCall) => boolean,
    label: string,
  ): Promise<OutboundCall> {
    return await this.#host.waitForRequest(predicate, label)
  }

  holdNextReply(target: string): void {
    this.#host.holdNextReply(target)
  }

  releaseReply(call: OutboundCall, reply: unknown): void {
    this.#host.releaseReply(call, reply)
  }

  async waitForReplyCount(minimum: number, label: string): Promise<void> {
    await this.#waitFor(() => this.#host.replyCount() >= minimum, label)
  }

  async waitForIdle(label: string): Promise<void> {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    })
    await this.#waitFor(() => !this.snapshot().busy, label)
  }

  async trySelect(selector: string, value: string): Promise<boolean> {
    const doc = this.#frameDocument()
    const win = this.#frameWindow()
    const select = doc.querySelector<HTMLSelectElement>(selector)
    if (select === null || select.disabled) {
      return false
    }
    select.focus()
    select.value = value
    select.dispatchEvent(new win.Event('input', { bubbles: true }))
    select.dispatchEvent(new win.Event('change', { bubbles: true }))
    return true
  }

  async waitForSelectorEnabled(selector: string, label: string): Promise<void> {
    await this.#waitFor(() => {
      const element = this.#frameDocument().querySelector<HTMLSelectElement>(selector)
      return element !== null && !element.disabled
    }, label)
  }

  async waitForBranch(branchPlant: string, label: string): Promise<void> {
    await this.#waitFor(() => this.snapshot().branchPlant === branchPlant, label)
  }
}

function readInjectedErrors(win: IframeQualifyWindow | null): InjectedErrors {
  if (win === null) {
    return { consoleErrors: 0, pageErrors: 0 }
  }
  const errors = win.__RONDO_QUALIFY_ERRORS__
  if (errors === undefined) {
    return { consoleErrors: 0, pageErrors: 0 }
  }
  return errors
}

function readBranchSelector(doc: Document | null): {
  readonly value: string | null
  readonly disabled: boolean
} {
  if (doc === null) {
    return { value: null, disabled: false }
  }
  const selector = doc.querySelector<HTMLSelectElement>('#branch-plant')
  if (selector === null) {
    return { value: null, disabled: false }
  }
  return { value: selector.value, disabled: selector.disabled }
}

function isModalOpen(doc: Document | null): boolean {
  if (doc === null) {
    return false
  }
  return doc.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') !== null
}

function isPageBusy(doc: Document | null): boolean {
  if (doc === null) {
    return false
  }
  const text = doc.body?.innerText ?? ''
  return text.includes('Calling EnterpriseOne') || doc.querySelector('[aria-busy="true"]') !== null
}

function readScrollWidth(doc: Document | null): number {
  if (doc === null) {
    return 0
  }
  const root = doc.documentElement
  if (root === null) {
    return 0
  }
  return root.scrollWidth
}

function readClientWidth(win: IframeQualifyWindow | null): number {
  if (win === null) {
    return 1000
  }
  return win.innerWidth
}

function buildSnapshot(
  host: QualificationHost,
  doc: Document | null,
  win: IframeQualifyWindow | null,
): ScenarioSnapshot {
  const errors = readInjectedErrors(win)
  const counts = host.counts()
  const branch = readBranchSelector(doc)
  return {
    mode: detectMode(doc),
    branchPlant: branch.value,
    branchSelectorDisabled: branch.disabled,
    listenersBeforeMount: win?.__RONDO_QUALIFY_LISTENERS_INSTALLED__ === true,
    consoleErrors: errors.consoleErrors,
    pageErrors: errors.pageErrors,
    mutationCalls: counts.mutationCalls,
    readCalls: counts.readCalls,
    replyCalls: host.replyCount(),
    modalOpen: isModalOpen(doc),
    busy: isPageBusy(doc),
    scrollWidth: readScrollWidth(doc),
    clientWidth: readClientWidth(win),
  }
}

function detectMode(doc: Document | null): string {
  if (doc === null) {
    return 'unmounted'
  }
  const bodyText = doc.body?.innerText ?? ''
  if (bodyText.includes('Create a new app')) {
    return 'create'
  }
  const orchestrator = doc.querySelector<HTMLElement>(
    'section[aria-label="JDE Orchestrator Studio"]',
  )
  if (orchestrator !== null && orchestrator.getBoundingClientRect().height > 0) {
    return 'orchestrator'
  }
  const activeTab = doc.querySelector(
    '[role="tablist"][aria-label="Active Stack view"] [role="tab"][aria-selected="true"]',
  )
  const text = (activeTab?.textContent ?? 'run').trim().toLowerCase()
  if (text.includes('orchestration')) {
    return 'orchestrator'
  }
  if (text.includes('design')) {
    return 'design'
  }
  if (text.includes('json')) {
    return 'json'
  }
  return 'run'
}

export interface BrowserQualificationConfig {
  readonly scenario: ScenarioName
  readonly readAllowlist: ReadAllowlist
  readonly pagePath: string
  readonly playerCatalog?: readonly PlayerCatalogFixture[] | undefined
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function runBrowserQualification(
  config: BrowserQualificationConfig,
): Promise<ScenarioResult> {
  const host = new QualificationHost(config.readAllowlist, {
    playerCatalog: config.playerCatalog,
  })
  const target = window as ScenarioBrowserWindow
  delete target.AISProxy
  host.install(window)
  const page = new DomScenarioPage(host, config.pagePath)
  try {
    return await runScenario(config.scenario, page)
  } catch (error: unknown) {
    const snapshot = page.snapshot()
    const detail = errorText(error)
    return {
      name: config.scenario,
      ok: false,
      reason: detail,
      preAction: snapshot,
      postAction: snapshot,
      intents: page.outboundIntents(),
      checks: [{ label: 'scenario completed', ok: false, detail }],
    }
  }
}
