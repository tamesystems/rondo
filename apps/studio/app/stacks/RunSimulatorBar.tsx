import { css, on, type Handle } from 'remix/component'

import {
  assert,
  OutcomeUnknownError,
  wrapOrchestrationClient,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import {
  analyzeStackDataFlow,
  classifyJdeOutcome,
  createReadOnlyHostMembrane,
  detectReplyShape,
  explainJdeCallFailure,
  isOfflineMockEnterpriseOne,
  isReadOnlyAisServiceCall,
  loadJdeUserRoles,
  runStackSmokeChecklist,
  VERIFIED_READ_ONLY_ORCHESTRATIONS,
  walkBlockTree,
  type SmokeCheckStatus,
  type StackSelection,
  type StackSmokeChecklistReport,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import {
  Button,
  color,
  font,
  Icon,
  requestRender,
  SelectField,
  StatusBadge,
  TextField,
  TextInput,
  typeScale,
} from '@tamesystems/rondo-ui'

import {
  buildRedactedReplayFixture,
  collectCardPredicateTraces,
  type StateDiffEntry,
} from './causal-debug.ts'

export type SimulatedNetworkMode = 'normal' | 'dryRun' | 'slow' | 'error' | 'unknown' | 'empty'

export interface SimulatorConfig {
  readonly network: SimulatedNetworkMode
  readonly environment: string
  readonly userId: string
  readonly roles?: readonly string[] | undefined
  readonly urlSearch?: string | undefined
  readonly cafeOneValues?: string | undefined
}

export interface SimulatorCallTrace {
  readonly id: string
  readonly time: string
  readonly orchestration: string
  readonly mode: 'read' | 'write'
  readonly status: 'ok' | 'dryRun' | 'error' | 'unknown'
  readonly durationMs: number
  readonly rowCount?: number | undefined
  readonly inputs: unknown
  readonly reply?: unknown
  readonly errorMessage?: string | undefined
}

let traceSeq = 0

function formatTraceTime(): string {
  const now = new Date()
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  const ss = String(now.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

function safeJsonPreview(value: unknown): string {
  try {
    const text = JSON.stringify(value ?? {}, null, 2)
    return text.length > 2_000 ? `${text.slice(0, 2_000)}\n… (truncated)` : text
  } catch {
    return String(value)
  }
}

function detectReplyOutcome(reply: unknown): {
  readonly status: 'ok' | 'error'
  readonly rowCount?: number | undefined
} {
  const outcome = classifyJdeOutcome(reply)
  if (outcome.status === 'failure') {
    return { status: 'error' }
  }
  const shape = detectReplyShape(reply)
  return shape !== undefined ? { status: 'ok', rowCount: shape.rowCount } : { status: 'ok' }
}

export const COMMON_JDE_ROLES: readonly string[] = ['*ALL', 'CLERK', 'BUYER', 'AR_MGR', 'CNC_ADMIN']

export function defaultSimulatorConfig(base: EnterpriseOne): SimulatorConfig {
  return {
    network: 'normal',
    environment: base.user.environment ?? 'JDV920',
    userId: base.user.userId,
    roles: ['*ALL'],
    urlSearch: '',
    cafeOneValues: '',
  }
}

function isCustomRoleFilter(roles?: readonly string[]): boolean {
  if (!roles || roles.length === 0) {
    return false
  }
  return !(roles.length === 1 && roles[0] === '*ALL')
}

export function isSimulatorActive(sim: SimulatorConfig, base: EnterpriseOne): boolean {
  return (
    sim.network !== 'normal' ||
    sim.environment !== (base.user.environment ?? 'JDV920') ||
    sim.userId !== base.user.userId ||
    isCustomRoleFilter(sim.roles) ||
    Boolean(sim.urlSearch?.trim()) ||
    Boolean(sim.cafeOneValues?.trim())
  )
}

function parseSimCafeOneMap(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw?.trim()) {
    return out
  }
  for (const part of raw.split(',')) {
    const eq = part.indexOf('=')
    if (eq > 0) {
      const k = part.slice(0, eq).trim()
      const v = part.slice(eq + 1).trim()
      if (k !== '' && v !== '') {
        out[k] = v
      }
    }
  }
  return out
}

function buildEnvOptions(currentEnv: string): readonly { value: string; label: string }[] {
  const base = [
    { value: 'JDV920', label: 'JDV920 (Development)' },
    { value: 'JPY920', label: 'JPY920 (Prototype)' },
    { value: 'JPD920', label: 'JPD920 (Production)' },
  ]
  const clean = currentEnv.trim()
  if (clean !== '' && !base.some((o) => o.value === clean)) {
    return [{ value: clean, label: `${clean} (Active)` }, ...base]
  }
  return base
}

function describeServiceTarget(service: string, payload: unknown): string {
  if (
    typeof payload === 'object' &&
    payload !== null &&
    typeof (payload as { targetName?: unknown }).targetName === 'string'
  ) {
    return `${service} (${(payload as { targetName: string }).targetName})`
  }
  return service
}

export function resolveSimulatedMode(
  call: {
    readonly kind: 'orchestration' | 'service'
    readonly target: string
    readonly payload?: unknown
  },
  mutationNames?: ReadonlySet<string>,
): 'read' | 'write' {
  if (call.kind === 'service') {
    return isReadOnlyAisServiceCall(call.target, call.payload) ? 'read' : 'write'
  }
  return mutationNames?.has(call.target) ? 'write' : 'read'
}

async function runSimulatedInterceptorCall(
  sim: SimulatorConfig,
  mode: 'read' | 'write',
  label: string,
  spoken: string,
  payload: unknown,
  next: () => Promise<unknown>,
): Promise<{ readonly reply: unknown; readonly dryRun: boolean }> {
  if (sim.network === 'dryRun' && mode === 'write') {
    return {
      dryRun: true,
      reply: {
        jde__status: 'SUCCESS',
        dryRun: true,
        orchestration: label,
        message: `Dry-run simulated ${spoken} (no live JD Edwards write was sent).`,
        payload,
      },
    }
  }
  if (sim.network === 'slow') {
    await new Promise((resolve) => setTimeout(resolve, 1_500))
  }
  if (sim.network === 'error') {
    return {
      dryRun: false,
      reply: {
        status: 'ERROR',
        message: `Simulated JDE error from ${spoken}.`,
        sysErrors: [{ TITLE: 'Simulated failure', DESC: `Rejected ${spoken} for testing.` }],
      },
    }
  }
  if (sim.network === 'unknown') {
    throw new OutcomeUnknownError(`Simulated network timeout from ${spoken}.`)
  }
  if (sim.network === 'empty' && mode === 'read') {
    return {
      dryRun: false,
      reply: {
        jde__status: 'SUCCESS',
        ServiceRequest1: { fs_DATABROWSE_EMPTY: { data: { gridData: { rowset: [] } } } },
        rows: [],
      },
    }
  }
  return { dryRun: false, reply: await next() }
}

/** Error and timeout simulations answer every call themselves, so they also answer AIS service reads on a session that has no service channel. Other modes keep that session's own refusal. */
function simulationHost(host: EnterpriseOne['client'], network: SimulatedNetworkMode) {
  if (host.callAISService !== undefined || (network !== 'error' && network !== 'unknown')) {
    return host
  }
  const callAISService = async (service: string) =>
    assert(false, `The ${network} simulation answers ${service} without the host`)
  const wrapped = { ...wrapOrchestrationClient(host, (_call, next) => next()), callAISService }
  const rootSym = Symbol.for('rondo.rootOrchestrationClient')
  const rootClient = (host as unknown as Record<symbol, unknown>)[rootSym] ?? host
  Object.defineProperty(wrapped, rootSym, { value: rootClient, enumerable: false })
  return wrapped
}

function shouldBlockSimulatedLiveWrite(
  hasIdentityOverride: boolean,
  mode: 'read' | 'write',
  network: SimulatedNetworkMode,
): boolean {
  return (
    hasIdentityOverride &&
    mode === 'write' &&
    network !== 'dryRun' &&
    network !== 'error' &&
    network !== 'unknown'
  )
}

/** True when Studio Simulator overrides identity/env/roles on a live (non-mock) EnterpriseOne host. */
export function hasSimulatorIdentityOverride(sim: SimulatorConfig, base: EnterpriseOne): boolean {
  return (
    !isOfflineMockEnterpriseOne(base) &&
    (sim.environment !== (base.user.environment ?? 'JDV920') ||
      sim.userId !== base.user.userId ||
      isCustomRoleFilter(sim.roles))
  )
}

/**
 * Wraps an EnterpriseOne connection with optional Studio Run-mode fault injection, dry-run writes, and call tracing for both `invoke` and `callAISService`.
 * Simulated replies name a call by its label in `bindings`, or by its orchestration or service name when no binding describes it.
 */
export function wrapSimulatedEnterpriseOne(
  base: EnterpriseOne,
  sim: SimulatorConfig,
  mutationNames?: ReadonlySet<string>,
  onTrace?: (trace: SimulatorCallTrace) => void,
  bindings?: StackSpec['orchestrations'],
  verifiedReadOnlyOrchestrations?: ReadonlySet<string>,
): EnterpriseOne {
  if (!isSimulatorActive(sim, base) && onTrace === undefined) {
    return base
  }
  const user = {
    ...base.user,
    userId: sim.userId.trim() || base.user.userId,
    environment: sim.environment.trim() || base.user.environment,
  }
  const simCafeOne = parseSimCafeOneMap(sim.cafeOneValues)
  const hasSimCafeOne = Object.keys(simCafeOne).length > 0
  const hasIdentityOverride = hasSimulatorIdentityOverride(sim, base)
  const bindingLabels = new Map(Object.values(bindings ?? {}).map((b) => [b.name, b.label]))
  const readCafeOneOverride = hasSimCafeOne
    ? (keyOrId: string, byDesc?: boolean) =>
        simCafeOne[keyOrId.trim()] ?? base.readCafeOneInterconnect?.(keyOrId, byDesc)
    : undefined
  const wrapClient = (sourceClient: EnterpriseOne['client']): EnterpriseOne['client'] => {
    const host = simulationHost(sourceClient, sim.network)
    return wrapOrchestrationClient(host, async (call, next) => {
      const started = Date.now()
      const mode = resolveSimulatedMode(call, mutationNames)
      const label =
        call.kind === 'service' ? describeServiceTarget(call.target, call.payload) : call.target
      const spoken = (call.kind === 'orchestration' && bindingLabels.get(call.target)) || label
      const id = `trace-${++traceSeq}`
      if (shouldBlockSimulatedLiveWrite(hasIdentityOverride, mode, sim.network)) {
        const errorMessage = `Blocked live write "${spoken}": Simulator identity/role overrides run in RehearsalRealm and cannot dispatch to live JD Edwards.`
        onTrace?.({
          id,
          time: formatTraceTime(),
          orchestration: label,
          mode,
          status: 'error',
          durationMs: 0,
          inputs: call.payload,
          errorMessage,
        })
        throw new Error(errorMessage)
      }
      try {
        const result = await runSimulatedInterceptorCall(
          sim,
          mode,
          label,
          spoken,
          call.payload,
          next,
        )
        const parsed = result.dryRun
          ? { status: 'dryRun' as const, rowCount: undefined }
          : detectReplyOutcome(result.reply)
        onTrace?.({
          id,
          time: formatTraceTime(),
          orchestration: label,
          mode,
          status: parsed.status,
          durationMs: Date.now() - started,
          rowCount: parsed.rowCount,
          inputs: call.payload,
          reply: result.reply,
        })
        return result.reply
      } catch (caught: unknown) {
        const status = caught instanceof OutcomeUnknownError ? 'unknown' : 'error'
        onTrace?.({
          id,
          time: formatTraceTime(),
          orchestration: label,
          mode,
          status,
          durationMs: Date.now() - started,
          inputs: call.payload,
          errorMessage: caught instanceof Error ? caught.message : String(caught),
        })
        throw caught
      }
    })
  }
  const shouldMembrane =
    hasIdentityOverride || (!isOfflineMockEnterpriseOne(base) && sim.network === 'dryRun')
  if (shouldMembrane) {
    return buildSimulatedReadOnlyHost({
      base,
      hasIdentityOverride,
      user,
      verifiedReadOnlyOrchestrations,
      readCafeOneOverride,
      wrapClient,
    })
  }
  return {
    ...base,
    user,
    ...(readCafeOneOverride !== undefined ? { readCafeOneInterconnect: readCafeOneOverride } : {}),
    client: wrapClient(base.client),
  }
}

function buildSimulatedReadOnlyHost(options: {
  readonly base: EnterpriseOne
  readonly hasIdentityOverride: boolean
  readonly user: EnterpriseOne['user']
  readonly verifiedReadOnlyOrchestrations: ReadonlySet<string> | undefined
  readonly readCafeOneOverride: EnterpriseOne['readCafeOneInterconnect'] | undefined
  readonly wrapClient: (sourceClient: EnterpriseOne['client']) => EnterpriseOne['client']
}): EnterpriseOne {
  return createReadOnlyHostMembrane(options.base, {
    reason: options.hasIdentityOverride
      ? 'Simulator identity/role overrides run in RehearsalRealm and cannot dispatch live writes.'
      : 'Safe dry-run runs in RehearsalRealm and cannot dispatch live writes or shell launches.',
    user: options.user,
    allowedReadOrchestrations:
      options.verifiedReadOnlyOrchestrations ?? VERIFIED_READ_ONLY_ORCHESTRATIONS,
    readCafeOneInterconnect: options.readCafeOneOverride,
    wrapReadOnlyClient: options.wrapClient,
  }).enterpriseOne
}

export interface RunSimulatorBarProps {
  readonly base: EnterpriseOne
  readonly spec?: StackSpec | undefined
  readonly config: SimulatorConfig
  readonly traces?: readonly SimulatorCallTrace[] | undefined
  readonly liveState?: Readonly<Record<string, unknown>> | undefined
  readonly stateDiffs?: readonly StateDiffEntry[] | undefined
  readonly activeCardId?: string | undefined
  readonly activeCardTitle?: string | undefined
  readonly allowedUrlParams?: readonly string[] | undefined
  /** Role names referenced in the current Stack's `hasRole` predicates. */
  readonly referencedRoles?: readonly string[] | undefined
  readonly onChange: (next: SimulatorConfig) => void
  readonly onReset: () => void
  readonly onClearTraces?: (() => void) | undefined
  readonly onFixBindingInDesign?: ((bindingKey: string) => void) | undefined
  readonly onJumpSelection?: ((selection: StackSelection) => void) | undefined
  readonly onOverrideStateKey?: ((key: string, value: string) => void) | undefined
  readonly inspectMode?: boolean | undefined
  readonly onToggleInspectMode?: (() => void) | undefined
  readonly connectionLabel?: string | undefined
}

const NETWORK_LABELS: Record<SimulatedNetworkMode, string> = {
  normal: 'Normal',
  dryRun: 'Safe dry-run (writes blocked)',
  slow: 'Slow (1.5s)',
  error: 'Error reply',
  unknown: 'Unconfirmed timeout',
  empty: 'Empty rows',
}

function traceBadgeProps(trace: SimulatorCallTrace): {
  readonly tone: 'success' | 'warning' | 'danger'
  readonly icon: 'check' | 'alert' | 'x'
  readonly label: string
} {
  if (trace.status === 'dryRun') {
    return { tone: 'warning', icon: 'alert', label: 'Dry-run blocked' }
  }
  if (trace.status === 'unknown') {
    return { tone: 'warning', icon: 'alert', label: 'Unconfirmed' }
  }
  if (trace.status === 'error') {
    return { tone: 'danger', icon: 'x', label: 'Error' }
  }
  const rowsSuffix =
    trace.rowCount !== undefined
      ? ` · ${trace.rowCount} ${trace.rowCount === 1 ? 'row' : 'rows'}`
      : ''
  return { tone: 'success', icon: 'check', label: `OK${rowsSuffix}` }
}

function renderTraceExplanation(
  trace: SimulatorCallTrace,
  spec: StackSpec | undefined,
  onFixBindingInDesign: ((bindingKey: string) => void) | undefined,
) {
  const explanation = explainJdeCallFailure({
    orchestration: trace.orchestration,
    status: trace.status,
    inputs: trace.inputs,
    reply: trace.reply,
    errorMessage: trace.errorMessage,
    spec,
  })
  if (explanation === undefined) {
    return null
  }
  const bindingKey = explanation.bindingKey
  return (
    <div mix={explainBox}>
      <div mix={explainTextWrap}>
        <strong mix={explainHeadline}>{explanation.summary}</strong>
        <span mix={explainGuidance}>{explanation.suggestion}</span>
      </div>
      {bindingKey !== undefined && onFixBindingInDesign ? (
        <Button size="sm" variant="secondary" onPress={() => onFixBindingInDesign(bindingKey)}>
          Fix binding in Design
        </Button>
      ) : null}
    </div>
  )
}

function diffPrefix(change: StateDiffEntry['change']): string {
  if (change === 'added') {
    return '+'
  }
  return change === 'removed' ? '−' : '~'
}

function renderTracePanel(options: {
  readonly traces: readonly SimulatorCallTrace[]
  readonly spec: StackSpec | undefined
  readonly activeCardId?: string | undefined
  readonly liveState?: Readonly<Record<string, unknown>> | undefined
  readonly stateDiffs?: readonly StateDiffEntry[] | undefined
  readonly copiedFixture: boolean
  readonly onCopyFixture: () => void
  readonly onClear?: (() => void) | undefined
  readonly onFixBindingInDesign?: ((bindingKey: string) => void) | undefined
}) {
  const { traces, spec, stateDiffs = [], onClear, onFixBindingInDesign } = options
  return (
    <div mix={traceWrap} aria-label="JD Edwards call log">
      <div mix={traceHeaderRow}>
        <span mix={traceHeading}>
          Recent JD Edwards calls — click any entry to inspect exact inputs and reply JSON
        </span>
        <div mix={causalHeaderBtns}>
          {traces.length > 0 && spec !== undefined ? (
            <Button size="sm" variant="secondary" onPress={options.onCopyFixture}>
              <Icon name={options.copiedFixture ? 'check' : 'copy'} size={12} />
              {options.copiedFixture ? 'Copied redacted fixture' : 'Copy redacted fixture'}
            </Button>
          ) : null}
          {traces.length > 0 && onClear ? (
            <Button size="sm" variant="ghost" onPress={onClear}>
              Clear log
            </Button>
          ) : null}
        </div>
      </div>
      {stateDiffs.length > 0 ? (
        <div mix={diffStrip} aria-label="Latest state changes">
          <span mix={diffStripLabel}>Last state diff:</span>
          {stateDiffs.map((diff) => (
            <span key={diff.key} mix={diffChip}>
              {`${diffPrefix(diff.change)} ${diff.key}: ${diff.summary}`}
            </span>
          ))}
        </div>
      ) : null}
      {traces.length === 0 ? (
        <p mix={traceEmpty}>
          Run any lookup or button below to inspect exact JD Edwards inputs and replies.
        </p>
      ) : (
        <div mix={traceList}>
          {traces.map((trace) => {
            const badge = traceBadgeProps(trace)
            const isFailure = trace.status === 'error' || trace.status === 'unknown'
            return (
              <details key={trace.id} open={isFailure || undefined} mix={traceCard}>
                <summary mix={traceSummary}>
                  <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
                  <code mix={traceOrch}>{trace.orchestration}</code>
                  <span mix={trace.mode === 'write' ? traceWriteTag : traceReadTag}>
                    {trace.mode === 'write' ? 'Write' : 'Read'}
                  </span>
                  <span mix={traceMeta}>{`${trace.durationMs} ms · ${trace.time}`}</span>
                </summary>
                {renderTraceExplanation(trace, spec, onFixBindingInDesign)}
                <div mix={traceBodyGrid}>
                  <div mix={tracePane}>
                    <span mix={tracePaneLabel}>Sent to JD Edwards</span>
                    <pre mix={tracePre}>{safeJsonPreview(trace.inputs)}</pre>
                  </div>
                  <div mix={tracePane}>
                    <span mix={tracePaneLabel}>
                      {trace.errorMessage ? 'Error details' : 'Reply from JD Edwards'}
                    </span>
                    <pre mix={tracePre}>{trace.errorMessage ?? safeJsonPreview(trace.reply)}</pre>
                  </div>
                </div>
              </details>
            )
          })}
        </div>
      )}
    </div>
  )
}

function toggleSimRole(current: readonly string[] | undefined, role: string): readonly string[] {
  const existing = current && current.length > 0 ? current : ['*ALL']
  if (role === '*ALL') {
    return ['*ALL']
  }
  const withoutAll = existing.filter((r) => r !== '*ALL')
  const next = withoutAll.includes(role)
    ? withoutAll.filter((r) => r !== role)
    : [...withoutAll, role]
  return next.length === 0 ? ['*ALL'] : next
}

function buildRoleChipList(
  loadedRoles: readonly string[],
  referencedRoles: readonly string[] | undefined,
  activeRoles: readonly string[],
): string[] {
  const seen = new Set<string>(['*ALL'])
  const add = (r: string) => {
    const clean = r.trim().toUpperCase()
    if (clean !== '') {
      seen.add(clean)
    }
  }
  for (const r of loadedRoles) {
    add(r)
  }
  for (const r of referencedRoles ?? []) {
    add(r)
  }
  for (const r of activeRoles) {
    add(r)
  }
  if (loadedRoles.length === 0) {
    for (const fallback of COMMON_JDE_ROLES) {
      add(fallback)
    }
  }
  return [...seen]
}

interface RoleControlsOptions {
  readonly config: SimulatorConfig
  readonly loadedRoles: readonly string[]
  readonly rolesSource: 'f95921' | 'host' | 'none'
  readonly loadingRoles: boolean
  readonly referencedRoles: readonly string[] | undefined
  readonly customRoleDraft: string
  readonly onLoadLiveRoles: () => void
  readonly onCustomRoleInput: (value: string) => void
  readonly onAddCustomRole: () => void
  readonly onChange: (next: SimulatorConfig) => void
}

function roleSourceLabel(source: 'f95921' | 'host' | 'none', count: number): string {
  if (source === 'f95921') {
    return `F95921 live (${count})`
  }
  if (source === 'host') {
    return 'Host sign-in role'
  }
  return 'Sample presets'
}

function renderRoleMatrixChips(opts: RoleControlsOptions) {
  const activeRoles =
    opts.config.roles && opts.config.roles.length > 0 ? opts.config.roles : ['*ALL']
  const chipList = buildRoleChipList(opts.loadedRoles, opts.referencedRoles, activeRoles)
  return (
    <div mix={roleRow}>
      <div mix={roleLabelWrap}>
        <span mix={roleLabel}>Simulated JDE roles (F95921)</span>
        <span mix={roleSourceTag}>
          {roleSourceLabel(opts.rolesSource, opts.loadedRoles.length)}
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={opts.loadingRoles}
          onPress={opts.onLoadLiveRoles}
        >
          {opts.loadingRoles ? 'Loading F95921…' : 'Load my F95921 roles'}
        </Button>
      </div>
      <div mix={roleControlsRight}>
        <div role="group" aria-label="Simulated JD Edwards roles" mix={roleChipGroup}>
          {chipList.map((roleName) => {
            const selected = activeRoles.includes(roleName)
            return (
              <button
                key={roleName}
                type="button"
                aria-pressed={selected}
                mix={[
                  roleChip,
                  selected ? roleChipActive : undefined,
                  on('click', () =>
                    opts.onChange({
                      ...opts.config,
                      roles: toggleSimRole(opts.config.roles, roleName),
                    }),
                  ),
                ]}
              >
                {roleName}
              </button>
            )
          })}
        </div>
        <div mix={customRoleForm}>
          <TextInput
            type="text"
            size="xs"
            width="auto"
            ariaLabel="Add custom JD Edwards role"
            placeholder="+ Custom role…"
            value={opts.customRoleDraft}
            onChange={(nextVal) => opts.onCustomRoleInput(nextVal)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                opts.onAddCustomRole()
              }
            }}
          />
          <Button
            size="sm"
            variant="ghost"
            disabled={opts.customRoleDraft.trim() === ''}
            onPress={opts.onAddCustomRole}
          >
            Add
          </Button>
        </div>
      </div>
    </div>
  )
}

function renderSimulatorControls(
  opts: RoleControlsOptions & { readonly allowedUrlParams: readonly string[] | undefined },
) {
  const { config, allowedUrlParams, onChange } = opts
  const paramHint =
    allowedUrlParams && allowedUrlParams.length > 0
      ? `Allowed CaféOne params: ${allowedUrlParams.join(', ')}`
      : 'Enable inbound URL parameters in Design → Stack settings to test CaféOne links.'
  return (
    <div mix={simControlsStack}>
      <div mix={simGrid}>
        <SelectField
          id="sim-network-mode"
          label="Simulated JDE response"
          value={config.network}
          options={[
            { value: 'normal', label: 'Normal (use live / mock replies)' },
            { value: 'dryRun', label: 'Safe dry-run (run live lookups, block writes)' },
            { value: 'slow', label: 'Slow network (1.5s delay)' },
            { value: 'error', label: 'Error reply (JDE rejection)' },
            { value: 'unknown', label: 'Unconfirmed timeout (OutcomeUnknown)' },
            { value: 'empty', label: 'Empty lookup result (0 rows)' },
          ]}
          onChange={(value) => onChange({ ...config, network: value as SimulatedNetworkMode })}
        />
        <SelectField
          id="sim-env"
          label="Simulated environment"
          value={config.environment}
          options={buildEnvOptions(config.environment)}
          onChange={(environment) => onChange({ ...config, environment })}
        />
        <TextField
          id="sim-user"
          label="Simulated user ID"
          value={config.userId}
          placeholder="STUDIO_BA"
          onChange={(userId) => onChange({ ...config, userId })}
        />
        <TextField
          id="sim-url-params"
          label="CaféOne URL params"
          value={config.urlSearch ?? ''}
          placeholder={
            allowedUrlParams && allowedUrlParams.length > 0
              ? `?${allowedUrlParams[0]}=00030`
              : '?branch=00030'
          }
          hint={paramHint}
          onChange={(urlSearch) => onChange({ ...config, urlSearch })}
        />
        <TextField
          id="sim-cafeone-interconnect"
          label="CaféOne Interconnect values"
          value={config.cafeOneValues ?? ''}
          placeholder="1=240118, 2=4242"
          hint="Simulates top.getFormInterconnectById for cafeOneParams bindings."
          onChange={(cafeOneValues) => onChange({ ...config, cafeOneValues })}
        />
      </div>
      {renderRoleMatrixChips(opts)}
    </div>
  )
}

function summarizeStateValue(val: unknown): {
  readonly summary: string
  readonly expandable: boolean
} {
  if (val === undefined || val === null || val === '') {
    return { summary: '(empty)', expandable: false }
  }
  if (Array.isArray(val)) {
    return {
      summary: `${val.length} ${val.length === 1 ? 'row' : 'rows'}`,
      expandable: val.length > 0,
    }
  }
  if (typeof val === 'object') {
    const keys = Object.keys(val as Record<string, unknown>)
    return {
      summary: `{ ${keys.length} ${keys.length === 1 ? 'field' : 'fields'} }`,
      expandable: keys.length > 0,
    }
  }
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return { summary: String(val), expandable: false }
  }
  return { summary: safeJsonPreview(val), expandable: false }
}

function renderStateLineageChips(
  key: string,
  spec: StackSpec | undefined,
  onJumpSelection: ((selection: StackSelection) => void) | undefined,
) {
  if (spec === undefined) {
    return null
  }
  const lineage = analyzeStackDataFlow(spec).byStateKey[key]
  if (!lineage || (lineage.writers.length === 0 && lineage.readers.length === 0)) {
    return null
  }
  const refs = [...lineage.writers.slice(0, 2), ...lineage.readers.slice(0, 2)]
  return (
    <div mix={lineageChipRow}>
      {refs.map((ref, idx) => (
        <button
          key={`${key}-${ref.role}-${idx}`}
          type="button"
          disabled={!onJumpSelection}
          mix={[
            lineageChip,
            on('click', () => {
              onJumpSelection?.(ref.selection)
            }),
          ]}
        >
          {`${ref.role === 'writer' ? 'Set by:' : 'Used by:'} ${ref.label}`}
        </button>
      ))}
    </div>
  )
}

function resolvePredicateBadge(
  kind: 'visible' | 'disabled' | 'cardGuard' | 'resourceEnabled',
  matched: boolean,
): {
  readonly tone: 'success' | 'warning' | 'neutral'
  readonly icon: 'check' | 'alert' | 'info'
  readonly label: string
} {
  if (kind === 'disabled') {
    return matched
      ? { tone: 'warning', icon: 'alert', label: 'Disabled' }
      : { tone: 'success', icon: 'check', label: 'Enabled' }
  }
  if (kind === 'cardGuard') {
    return matched
      ? { tone: 'success', icon: 'check', label: 'Allowed' }
      : { tone: 'warning', icon: 'alert', label: 'Blocked' }
  }
  if (kind === 'resourceEnabled') {
    return matched
      ? { tone: 'success', icon: 'check', label: 'Active' }
      : { tone: 'neutral', icon: 'info', label: 'Paused' }
  }
  return matched
    ? { tone: 'success', icon: 'check', label: 'Visible' }
    : { tone: 'neutral', icon: 'info', label: 'Hidden' }
}

function renderPredicateCausalSection(options: {
  readonly spec: StackSpec | undefined
  readonly activeCardId: string | undefined
  readonly liveState: Readonly<Record<string, unknown>> | undefined
  readonly user: EnterpriseOne['user']
  readonly roles: readonly string[] | undefined
  readonly onJumpSelection: ((selection: StackSelection) => void) | undefined
}) {
  if (options.spec === undefined) {
    return null
  }
  const traces = collectCardPredicateTraces({
    spec: options.spec,
    cardId: options.activeCardId,
    state: options.liveState ?? options.spec.initialState,
    user: options.user,
    roles: options.roles,
  })
  if (traces.length === 0) {
    return null
  }
  return (
    <div mix={predicateCausalBox} aria-label="Active rule and disabled explanations">
      <span mix={traceHeading}>Why controls are shown, hidden, or disabled</span>
      <div mix={predicateList}>
        {traces.map((entry) => {
          const badge = resolvePredicateBadge(entry.kind, entry.matched)
          return (
            <div key={entry.id} mix={predicateRow}>
              <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
              <div mix={predicateCopy}>
                <strong mix={predicateTarget}>{entry.targetLabel}</strong>
                <span mix={predicateExpr}>{entry.summary}</span>
              </div>
              {options.onJumpSelection ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => options.onJumpSelection?.(entry.selection)}
                >
                  Inspect
                </Button>
              ) : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function renderStateName(label: string | undefined, key: string) {
  return label && label !== key ? (
    <span mix={stateLabel}>
      {`${label} `}
      <code mix={stateAlias}>{`(${key})`}</code>
    </span>
  ) : (
    <code mix={stateAlias}>{key}</code>
  )
}

function collectApprovalStateKeys(spec: StackSpec | undefined): ReadonlySet<string> {
  const keys = new Set<string>()
  const text = JSON.stringify(spec?.approvals ?? {})
  for (const match of text.matchAll(/\{\{\s*state\.([A-Za-z0-9_]+)/g)) {
    if (match[1] !== undefined) {
      keys.add(match[1])
    }
  }
  for (const match of text.matchAll(/"\$state"\s*:\s*"([A-Za-z0-9_]+)/g)) {
    if (match[1] !== undefined) {
      keys.add(match[1])
    }
  }
  return keys
}

function isScalarStateValue(val: unknown): val is null | undefined | string | number | boolean {
  return (
    val === null ||
    val === undefined ||
    typeof val === 'string' ||
    typeof val === 'number' ||
    typeof val === 'boolean'
  )
}

function renderLiveStateEntry(options: {
  readonly key: string
  readonly val: unknown
  readonly label: string | undefined
  readonly spec: StackSpec | undefined
  readonly protectedApprovalKeys: ReadonlySet<string>
  readonly onJumpSelection: ((selection: StackSelection) => void) | undefined
  readonly onOverrideStateKey: ((key: string, value: string) => void) | undefined
}) {
  const { key, val, label, spec, protectedApprovalKeys, onJumpSelection, onOverrideStateKey } =
    options
  const name = label && label !== key ? `${label} (${key})` : key
  const info = summarizeStateValue(val)
  if (info.expandable) {
    return (
      <details key={key} mix={traceCard}>
        <summary mix={stateSummaryRow}>
          {renderStateName(label, key)}
          <span mix={stateBadge}>{info.summary}</span>
        </summary>
        {renderStateLineageChips(key, spec, onJumpSelection)}
        <div mix={statePreWrap}>
          <pre mix={tracePre}>{safeJsonPreview(val)}</pre>
        </div>
      </details>
    )
  }
  const scalarVal = isScalarStateValue(val) ? val : undefined
  const canOverride =
    isScalarStateValue(val) && Boolean(onOverrideStateKey) && !protectedApprovalKeys.has(key)
  return (
    <div key={key} mix={stateFlatCard}>
      <div mix={stateFlatRow}>
        {renderStateName(label, key)}
        {canOverride && onOverrideStateKey ? (
          <div mix={stateOverrideWrap}>
            <TextInput
              size="xs"
              ariaLabel={`Override live value for ${name}`}
              value={scalarVal === null || scalarVal === undefined ? '' : String(scalarVal)}
              onChange={(nextVal) => onOverrideStateKey(key, nextVal)}
            />
          </div>
        ) : (
          <span mix={stateScalar}>{info.summary}</span>
        )}
      </div>
      {renderStateLineageChips(key, spec, onJumpSelection)}
    </div>
  )
}

function renderLiveStatePanel(options: {
  readonly liveState: Readonly<Record<string, unknown>> | undefined
  readonly activeCardTitle: string | undefined
  readonly activeCardId: string | undefined
  readonly spec: StackSpec | undefined
  readonly user: EnterpriseOne['user']
  readonly roles: readonly string[] | undefined
  readonly onJumpSelection?: ((selection: StackSelection) => void) | undefined
  readonly onOverrideStateKey?: ((key: string, value: string) => void) | undefined
}) {
  const { liveState, activeCardTitle, spec, onJumpSelection, onOverrideStateKey } = options
  const labels = new Map<string, string>()
  for (const card of spec?.cards ?? []) {
    walkBlockTree(card.blocks, (block) => {
      if (block.kind === 'form') {
        for (const field of block.fields) {
          if (!labels.has(field.stateKey) || card.id === options.activeCardId) {
            labels.set(field.stateKey, field.label)
          }
        }
      }
    })
  }
  const entries = Object.entries(liveState ?? {}).filter(([k]) => !k.startsWith('__'))
  const protectedApprovalKeys = collectApprovalStateKeys(spec)
  return (
    <div mix={traceWrap} aria-label="Live Stack state">
      <div mix={debuggerSplitGrid}>
        <div mix={predicateCausalBox}>
          <span mix={traceHeading}>
            {activeCardTitle
              ? `Live values on "${activeCardTitle}" — edit values to test rules live`
              : 'Live Stack values — edit values to test rules live'}
          </span>
          {entries.length === 0 ? (
            <p mix={traceEmpty}>No live values yet. Interact with fields or run a lookup below.</p>
          ) : (
            <div mix={stateList}>
              {entries.map(([key, val]) =>
                renderLiveStateEntry({
                  key,
                  val,
                  label: labels.get(key),
                  spec,
                  protectedApprovalKeys,
                  onJumpSelection,
                  onOverrideStateKey,
                }),
              )}
            </div>
          )}
        </div>
        {renderPredicateCausalSection({
          spec,
          activeCardId: options.activeCardId,
          liveState,
          user: options.user,
          roles: options.roles,
          onJumpSelection,
        })}
      </div>
    </div>
  )
}

type SimulatorPanel = 'none' | 'sim' | 'trace' | 'state' | 'smoke'

function smokeTone(status: SmokeCheckStatus): 'success' | 'warning' | 'danger' {
  if (status === 'pass') {
    return 'success'
  }
  return status === 'warn' ? 'warning' : 'danger'
}

function smokeIcon(status: SmokeCheckStatus): 'check' | 'alert' | 'x' {
  if (status === 'pass') {
    return 'check'
  }
  return status === 'warn' ? 'alert' : 'x'
}

function smokeLabel(status: SmokeCheckStatus): string {
  if (status === 'pass') {
    return 'Pass'
  }
  return status === 'warn' ? 'Review' : 'Fail'
}

function renderSmokeChecklistPanel(
  report: StackSmokeChecklistReport | undefined,
  running: boolean,
  onRerun: () => void,
) {
  return (
    <div mix={traceWrap} aria-label="Automated edge-case readiness checklist">
      <div mix={traceHeaderRow}>
        <span mix={traceHeading}>
          {report
            ? `Edge-case readiness check (${report.passed} passed, ${report.warned} warnings, ${report.failed} failed · ${report.durationMs}ms)`
            : 'Exercises read-only entry across Empty, Error, and Timeout states without mutating JDE.'}
        </span>
        <Button size="sm" variant="secondary" disabled={running} onPress={onRerun}>
          <Icon name="rotate" size={12} />
          {running ? 'Checking…' : 'Re-run check'}
        </Button>
      </div>
      {report ? (
        <ul mix={smokeList}>
          {report.checks.map((item) => (
            <li key={item.id} mix={smokeItem}>
              <StatusBadge
                tone={smokeTone(item.status)}
                icon={smokeIcon(item.status)}
                label={smokeLabel(item.status)}
              />
              <div mix={smokeItemText}>
                <strong mix={smokeItemTitle}>{item.label}</strong>
                <span mix={smokeItemDetail}>{item.detail}</span>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function renderSimToolToggle(options: {
  readonly active: boolean
  readonly disabled?: boolean | undefined
  readonly icon: 'search' | 'checkCircle' | 'code' | 'activity' | 'play'
  readonly label: string
  readonly onPress: () => void
}) {
  return (
    <button
      type="button"
      disabled={options.disabled}
      aria-pressed={options.active}
      aria-label={options.label}
      title={options.label}
      mix={[options.active ? simToolBtnActive : simToolBtn, on('click', options.onPress)]}
    >
      <Icon name={options.icon} size={13} />
      <span>{options.label}</span>
    </button>
  )
}

function renderInspectModeButton(
  inspectMode: boolean,
  onToggleInspectMode: (() => void) | undefined,
) {
  if (!onToggleInspectMode) {
    return null
  }
  return renderSimToolToggle({
    active: inspectMode,
    icon: 'search',
    label: inspectMode ? 'Click any block…' : 'Inspect element',
    onPress: onToggleInspectMode,
  })
}

function renderSmokeCheckButton(
  hasSpec: boolean,
  panel: SimulatorPanel,
  runningSmoke: boolean,
  onRunSmokeCheck: () => void,
) {
  if (!hasSpec) {
    return null
  }
  return renderSimToolToggle({
    active: panel === 'smoke',
    disabled: runningSmoke,
    icon: 'checkCircle',
    label: runningSmoke ? 'Checking…' : 'Edge-case check',
    onPress: onRunSmokeCheck,
  })
}

function renderExpandedSimTools(options: {
  readonly active: boolean
  readonly panel: SimulatorPanel
  readonly traceCount: number
  readonly stateCount: number
  readonly inspectMode: boolean
  readonly hasSpec: boolean
  readonly runningSmoke: boolean
  readonly onToggleInspectMode?: (() => void) | undefined
  readonly onRunSmokeCheck: () => void
  readonly onTogglePanel: (target: Exclude<SimulatorPanel, 'none'>) => void
}) {
  const {
    active,
    panel,
    traceCount,
    stateCount,
    inspectMode,
    hasSpec,
    runningSmoke,
    onToggleInspectMode,
    onRunSmokeCheck,
    onTogglePanel,
  } = options
  return (
    <>
      {renderInspectModeButton(inspectMode, onToggleInspectMode)}
      {renderSmokeCheckButton(hasSpec, panel, runningSmoke, onRunSmokeCheck)}
      {renderSimToolToggle({
        active: panel === 'state',
        icon: 'code',
        label: stateCount > 0 ? `Live state (${stateCount})` : 'Live state',
        onPress: () => onTogglePanel('state'),
      })}
      {renderSimToolToggle({
        active: panel === 'trace',
        icon: 'activity',
        label: traceCount > 0 ? `Call log (${traceCount})` : 'Call log',
        onPress: () => onTogglePanel('trace'),
      })}
      {renderSimToolToggle({
        active: active || panel === 'sim',
        icon: 'play',
        label: panel === 'sim' ? 'Hide simulator' : 'Simulate edge states',
        onPress: () => onTogglePanel('sim'),
      })}
    </>
  )
}

function renderSimulatingBadge(network: SimulatedNetworkMode) {
  const rejected = network === 'error'
  return (
    <StatusBadge
      tone={rejected ? 'danger' : 'warning'}
      icon={rejected ? 'xCircle' : 'alert'}
      label={`Simulating: ${NETWORK_LABELS[network]}`}
    />
  )
}

function renderSimulatorTopRow(options: {
  readonly active: boolean
  readonly isLiveConnection: boolean
  readonly connectionLabel: string
  readonly toolsOpen: boolean
  readonly panel: SimulatorPanel
  readonly summaryText: string
  readonly network: SimulatedNetworkMode
  readonly traceCount: number
  readonly stateCount: number
  readonly inspectMode: boolean
  readonly hasSpec: boolean
  readonly runningSmoke: boolean
  readonly onReset: () => void
  readonly onToggleTools: () => void
  readonly onToggleInspectMode?: (() => void) | undefined
  readonly onRunSmokeCheck: () => void
  readonly onTogglePanel: (target: Exclude<SimulatorPanel, 'none'>) => void
}) {
  const { active, isLiveConnection, connectionLabel, toolsOpen, panel, summaryText, traceCount } =
    options
  const expanded = toolsOpen || active || options.inspectMode || panel !== 'none'
  const toolsToggleLabel = expanded
    ? 'Hide trace & state'
    : `Trace & state${traceCount > 0 ? ` (${traceCount})` : ''}`
  return (
    <div mix={simTopRow}>
      <div mix={simSummary}>
        <span aria-hidden="true" mix={[envDot, isLiveConnection ? envDotLive : envDotSandbox]} />
        {options.network === 'normal' ? (
          <span mix={[simTitle, isLiveConnection ? simTitleLive : undefined]}>
            {active ? 'Simulator' : connectionLabel}
          </span>
        ) : (
          renderSimulatingBadge(options.network)
        )}
        <span mix={simMeta} title={summaryText}>
          {summaryText}
        </span>
      </div>
      <div mix={simBtns}>
        {expanded ? renderExpandedSimTools(options) : null}
        {active ? (
          <button type="button" mix={[simToolBtn, on('click', options.onReset)]}>
            Reset
          </button>
        ) : null}
        <Button size="sm" variant="ghost" onPress={options.onToggleTools}>
          <Icon name="sliders" size={13} />
          {toolsToggleLabel}
        </Button>
      </div>
    </div>
  )
}

function formatSimulatorSummary(config: SimulatorConfig): string {
  const roles = isCustomRoleFilter(config.roles) ? (config.roles ?? []).join(', ') : '*ALL'
  const urlPart = config.urlSearch?.trim() ? ` · ${config.urlSearch.trim()}` : ''
  return `${config.environment} · ${config.userId} · role ${roles}${urlPart}`
}

function resolveSimWrapStyles(panel: SimulatorPanel, isLive: boolean) {
  return [simWrap, panel === 'none' ? simWrapCompact : undefined, isLive ? simWrapLive : undefined]
}

function copyRedactedTracesToClipboard(options: {
  readonly spec: StackSpec | undefined
  readonly activeCardId: string | undefined
  readonly traces: readonly SimulatorCallTrace[]
  readonly liveState: Readonly<Record<string, unknown>> | undefined
}): boolean {
  if (options.spec === undefined) {
    return false
  }
  const payload = buildRedactedReplayFixture({
    specId: options.spec.meta.id,
    cardId: options.activeCardId,
    traces: options.traces,
    liveState: options.liveState,
  })
  void navigator.clipboard?.writeText(JSON.stringify(payload, null, 2)).catch(() => undefined)
  return true
}

function renderActiveSimulatorPanel(options: {
  readonly panel: SimulatorPanel
  readonly props: RunSimulatorBarProps
  readonly loadedRoles: readonly string[]
  readonly rolesSource: 'f95921' | 'host' | 'none'
  readonly loadingRoles: boolean
  readonly customRoleDraft: string
  readonly smokeReport: StackSmokeChecklistReport | undefined
  readonly runningSmoke: boolean
  readonly copiedFixture: boolean
  readonly onLoadLiveRoles: () => void
  readonly onCustomRoleInput: (value: string) => void
  readonly onAddCustomRole: () => void
  readonly onRunSmokeCheck: () => void
  readonly onCopiedFixture: () => void
}) {
  const { panel, props } = options
  if (panel === 'sim') {
    return renderSimulatorControls({
      config: props.config,
      allowedUrlParams: props.allowedUrlParams,
      loadedRoles: options.loadedRoles,
      rolesSource: options.rolesSource,
      loadingRoles: options.loadingRoles,
      referencedRoles: props.referencedRoles,
      customRoleDraft: options.customRoleDraft,
      onLoadLiveRoles: options.onLoadLiveRoles,
      onCustomRoleInput: options.onCustomRoleInput,
      onAddCustomRole: options.onAddCustomRole,
      onChange: props.onChange,
    })
  }
  if (panel === 'trace') {
    return renderTracePanel({
      traces: props.traces ?? [],
      spec: props.spec,
      activeCardId: props.activeCardId,
      liveState: props.liveState,
      stateDiffs: props.stateDiffs,
      copiedFixture: options.copiedFixture,
      onCopyFixture: () => {
        if (
          copyRedactedTracesToClipboard({
            spec: props.spec,
            activeCardId: props.activeCardId,
            traces: props.traces ?? [],
            liveState: props.liveState,
          })
        ) {
          options.onCopiedFixture()
        }
      },
      onClear: props.onClearTraces,
      onFixBindingInDesign: props.onFixBindingInDesign,
    })
  }
  if (panel === 'state') {
    return renderLiveStatePanel({
      liveState: props.liveState,
      activeCardTitle: props.activeCardTitle,
      activeCardId: props.activeCardId,
      spec: props.spec,
      user: {
        ...props.base.user,
        userId: props.config.userId,
        environment: props.config.environment,
      },
      roles: props.config.roles,
      onJumpSelection: props.onJumpSelection,
      onOverrideStateKey: props.onOverrideStateKey,
    })
  }
  if (panel === 'smoke') {
    return renderSmokeChecklistPanel(
      options.smokeReport,
      options.runningSmoke,
      options.onRunSmokeCheck,
    )
  }
  return null
}

/** Collapsible Studio Run-mode simulator bar, live state inspector, & JD Edwards call log drawer. */
export function RunSimulatorBar(handle: Handle<RunSimulatorBarProps>) {
  let panel: SimulatorPanel = 'none'
  let toolsOpen = false
  let customRoleDraft = ''
  let loadedRoles: readonly string[] = []
  let rolesSource: 'f95921' | 'host' | 'none' = 'none'
  let loadingRoles = false
  let smokeReport: StackSmokeChecklistReport | undefined
  let runningSmoke = false
  let copiedFixture = false

  return () => {
    const props = handle.props
    const {
      base,
      spec,
      config,
      traces = [],
      liveState,
      onChange,
      onReset,
      inspectMode = false,
      onToggleInspectMode,
      connectionLabel = 'Simulator',
    } = props
    const active = isSimulatorActive(config, base)
    const isLiveConnection = connectionLabel.toLowerCase().includes('live')
    const summaryText = formatSimulatorSummary(config)
    const onTogglePanel = (target: Exclude<SimulatorPanel, 'none'>) => {
      panel = panel === target ? 'none' : target
      if (panel !== 'none') {
        toolsOpen = true
      }
      requestRender(handle)
    }
    const onToggleTools = () => {
      toolsOpen = !(toolsOpen || panel !== 'none')
      if (!toolsOpen) {
        panel = 'none'
      }
      requestRender(handle)
    }
    const onLoadLiveRoles = () => {
      if (loadingRoles) {
        return
      }
      loadingRoles = true
      requestRender(handle)
      void loadJdeUserRoles(base).then((res) => {
        loadingRoles = false
        loadedRoles = res.roles
        rolesSource = res.source
        requestRender(handle)
      })
    }
    const onRunSmokeCheck = () => {
      if (!spec || runningSmoke) {
        return
      }
      panel = 'smoke'
      runningSmoke = true
      requestRender(handle)
      void runStackSmokeChecklist(spec, base).then((report) => {
        smokeReport = report
        runningSmoke = false
        requestRender(handle)
      })
    }
    const onAddCustomRole = () => {
      const clean = customRoleDraft.trim().toUpperCase()
      if (clean === '') {
        return
      }
      customRoleDraft = ''
      onChange({ ...config, roles: toggleSimRole(config.roles, clean) })
      requestRender(handle)
    }

    return (
      <section aria-label="Run-mode simulator" mix={resolveSimWrapStyles(panel, isLiveConnection)}>
        {renderSimulatorTopRow({
          active,
          isLiveConnection,
          connectionLabel,
          toolsOpen,
          panel,
          summaryText,
          network: config.network,
          traceCount: traces.length,
          stateCount: Object.keys(liveState ?? {}).length,
          inspectMode,
          hasSpec: spec !== undefined,
          runningSmoke,
          onReset,
          onToggleTools,
          onToggleInspectMode,
          onRunSmokeCheck,
          onTogglePanel,
        })}
        {renderActiveSimulatorPanel({
          panel,
          props,
          loadedRoles,
          rolesSource,
          loadingRoles,
          customRoleDraft,
          smokeReport,
          runningSmoke,
          copiedFixture,
          onLoadLiveRoles,
          onCustomRoleInput: (value) => {
            customRoleDraft = value
            requestRender(handle)
          },
          onAddCustomRole,
          onRunSmokeCheck,
          onCopiedFixture: () => {
            copiedFixture = true
            requestRender(handle)
          },
        })}
      </section>
    )
  }
}

const simWrap = css({
  padding: '6px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  display: 'grid',
  gap: '10px',
  '@media print': { display: 'none' },
})
const simWrapCompact = css({
  padding: '2px 10px',
  background: color.surfaceSubtle,
  borderStyle: 'solid',
})
const simWrapLive = css({
  borderColor: color.borderStrong,
  background: color.surfaceSubtle,
})
const envDot = css({
  width: '7px',
  height: '7px',
  borderRadius: '999px',
  flexShrink: 0,
})
const envDotLive = css({
  background: color.successText,
})
const envDotSandbox = css({
  background: color.brand,
})
const simTitleLive = css({
  color: color.text,
})
const smokeList = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gap: '6px',
})
const smokeItem = css({
  display: 'flex',
  alignItems: 'flex-start',
  gap: '10px',
  padding: '6px 8px',
  borderRadius: '5px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
const smokeItemText = css({ display: 'grid', gap: '2px', minWidth: 0 })
const smokeItemTitle = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.text })
const smokeItemDetail = css({ fontSize: typeScale.xs, color: color.textSecondary })
const simTopRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  minWidth: 0,
  '@media (max-width: 899px)': { flexWrap: 'wrap' },
})
const simSummary = css({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  minWidth: 0,
  whiteSpace: 'nowrap',
  '& > :not(:last-child)': { flexShrink: 0 },
})
const simTitle = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.textSecondary })
const simMeta = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
})
const simBtns = css({
  display: 'flex',
  flexShrink: 0,
  alignItems: 'center',
  gap: '6px',
  '@media (max-width: 1099px)': { '& button[aria-pressed] > span': { display: 'none' } },
  '@media (max-width: 899px)': { flexWrap: 'wrap', flexShrink: 1 },
})
const simToolBtn = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  height: '26px',
  padding: '0 8px',
  borderRadius: '5px',
  border: '1px solid transparent',
  background: 'transparent',
  color: color.textSecondary,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  '&:hover:not(:disabled)': { background: color.surface, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  '&:disabled': { opacity: 0.55, cursor: 'default' },
})
const simToolBtnActive = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  height: '26px',
  padding: '0 8px',
  borderRadius: '5px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brandHover,
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
  '&:disabled': { opacity: 0.55, cursor: 'default' },
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-1px',
    borderColor: 'Highlight',
    color: 'Highlight',
  },
})
const simGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
  gap: '10px',
  paddingTop: '8px',
  borderTop: `1px solid ${color.border}`,
})
const traceWrap = css({
  display: 'grid',
  gap: '8px',
  paddingTop: '8px',
  borderTop: `1px solid ${color.border}`,
})
const traceHeaderRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const traceHeading = css({ fontSize: typeScale.xs, color: color.textSecondary })
const traceEmpty = css({ margin: 0, fontSize: typeScale.sm, color: color.textSecondary })
const traceList = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
  maxHeight: '320px',
  overflowY: 'auto',
})
const traceCard = css({
  flexShrink: 0,
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  overflow: 'hidden',
})
const traceSummary = css({
  listStyle: 'none',
  cursor: 'pointer',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
  padding: '6px 10px',
  fontSize: typeScale.sm,
  '&:hover': { background: color.surfaceSubtle },
})
const traceOrch = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
})
const traceReadTag = css({
  padding: '1px 6px',
  borderRadius: '999px',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  background: color.brandTint,
  color: color.brand,
})
const traceWriteTag = css({
  padding: '1px 6px',
  borderRadius: '999px',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  background: color.warningTint,
  color: color.warning,
})
const traceMeta = css({
  marginLeft: 'auto',
  fontSize: typeScale.xs,
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
})
const traceBodyGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
  gap: '8px',
  padding: '8px 10px',
  borderTop: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const tracePane = css({ display: 'grid', gap: '4px', minWidth: 0 })
const tracePaneLabel = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
})
const tracePre = css({
  margin: 0,
  padding: '8px',
  borderRadius: '4px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  lineHeight: 1.4,
  overflowX: 'auto',
  maxHeight: '160px',
  color: color.text,
})
const stateList = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
})
const stateLabel = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.text })
const stateAlias = css({ fontFamily: font.mono, fontWeight: 400, color: color.textSecondary })
const stateSummaryRow = css({
  listStyle: 'none',
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '10px',
  padding: '6px 10px',
  fontSize: typeScale.sm,
  '&:hover': { background: color.surfaceSubtle },
})
const stateFlatRow = css({
  flexShrink: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '10px',
  padding: '6px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  fontSize: typeScale.sm,
})
const stateBadge = css({
  padding: '1px 7px',
  borderRadius: '999px',
  fontSize: typeScale.xs,
  fontWeight: 600,
  background: color.brandTint,
  color: color.brand,
})
const stateScalar = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  color: color.text,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const simControlsStack = css({ display: 'grid', gap: '8px' })
const roleRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  paddingTop: '6px',
  borderTop: `1px solid ${color.border}`,
})
const roleLabelWrap = css({
  display: 'inline-flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px 8px',
})
const roleLabel = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.textSecondary })
const roleSourceTag = css({
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  padding: '1px 7px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const roleControlsRight = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
})
const roleChipGroup = css({ display: 'flex', flexWrap: 'wrap', gap: '6px' })
const customRoleForm = css({ display: 'inline-flex', alignItems: 'center', gap: '4px' })
const roleChip = css({
  appearance: 'none',
  margin: 0,
  padding: '3px 9px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.textSecondary,
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const roleChipActive = css({
  borderColor: color.brand,
  background: color.brandTint,
  color: color.brandHover,
  '&:hover': { borderColor: color.brandHover, color: color.brandHover },
  '@media (forced-colors: active)': {
    outline: '2px solid Highlight',
    outlineOffset: '-1px',
    borderColor: 'Highlight',
    color: 'Highlight',
  },
})
const statePreWrap = css({
  padding: '8px 10px',
  borderTop: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const explainBox = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px 12px',
  padding: '8px 10px',
  background: color.warningTint,
  borderTop: `1px solid ${color.border}`,
})
const explainTextWrap = css({
  display: 'grid',
  gap: '2px',
  flex: '1 1 240px',
  minWidth: 0,
})
const explainHeadline = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.warning,
})
const explainGuidance = css({
  fontSize: typeScale.xs,
  color: color.text,
  lineHeight: 1.4,
})
const causalHeaderBtns = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  flexWrap: 'wrap',
})
const diffStrip = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
  padding: '6px 8px',
  borderRadius: '6px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
const diffStripLabel = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
})
const diffChip = css({
  display: 'inline-flex',
  alignItems: 'center',
  padding: '1px 6px',
  borderRadius: '4px',
  background: color.brandTint,
  color: color.brandHover,
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
})
const stateFlatCard = css({
  display: 'grid',
  gap: '6px',
  padding: '6px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const stateOverrideWrap = css({
  width: '180px',
  maxWidth: '100%',
})
const lineageChipRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px',
  padding: '0 2px 2px',
})
const lineageChip = css({
  appearance: 'none',
  margin: 0,
  padding: '2px 7px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.brand,
  fontFamily: 'inherit',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  '&:hover:not(:disabled)': { borderColor: color.brand, background: color.brandTint },
  '&:disabled': { cursor: 'default', opacity: 0.7 },
})
const debuggerSplitGrid = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
  gap: '10px',
  alignItems: 'start',
  maxHeight: '320px',
  overflowY: 'auto',
  '@media (max-width: 960px)': {
    gridTemplateColumns: 'minmax(0, 1fr)',
  },
})
const predicateCausalBox = css({
  display: 'grid',
  gap: '6px',
  minWidth: 0,
})
const predicateList = css({ display: 'grid', gap: '6px' })
const predicateRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
  padding: '6px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const predicateCopy = css({
  display: 'grid',
  gap: '1px',
  flex: '1 1 220px',
  minWidth: 0,
})
const predicateTarget = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
})
const predicateExpr = css({
  fontSize: typeScale.xxs,
  fontFamily: font.mono,
  color: color.textSecondary,
  overflowWrap: 'anywhere',
})
