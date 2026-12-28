import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

import {
  analyzeJdeGroovyScript,
  analyzeOrchestrationGraph,
  applyOverlayPolicyToComparison,
  compareEnvironmentChain,
  compareEnvironmentClosure,
  createUnderstandEngine,
  formatCncCompareReportMarkdown,
  parseComponentDocument,
  parseOrchestrationMetadata,
  parseOverlayPolicy,
  simulateLogicExtension,
  STUDIO_COMPONENTS,
  synthesizeOrchestrationBlueprint,
  verifyOrchestratorWorkspace,
  type GitUdoRecord,
  type LogicExtensionDoc,
  type OverlayPolicy,
  type StudioReadClient,
  type StudioUdoType,
} from '../packages/rondo-orchestrator/src/core.ts'
import {
  createRedactor,
  loadCliStudioEnv,
  localStamp,
  openStudio,
  readCatalog,
  type Redactor,
  type StudioConnection,
  type StudioRuntime,
} from './studio-connection.ts'

// Zero-dependency local MCP server (JSON-RPC 2.0 over stdio) for JD Edwards Orchestrator Studio.
// Run with `pnpm run mcp:orchestrator` or point any coding agent at `node scripts/mcp-orchestrator.ts`.
// Studio tools read live AIS (E1_STUDIO_* or AIS_* settings) unless sample data is asked for with
// `sample: true`, `--sample` or `RONDO_ORCH_SAMPLE=1`. Every tool reply carries its provenance.

export interface OrchestratorMcpRequest {
  readonly jsonrpc?: string | undefined
  readonly id?: string | number | null | undefined
  readonly method: string
  readonly params?: Record<string, unknown> | undefined
}

export interface OrchestratorMcpOptions extends StudioRuntime {
  /** Server-wide sample mode (`--sample`); a call's `sample` argument takes precedence. */
  readonly sample?: boolean | undefined
}

export interface OrchestratorMcpResponse {
  readonly jsonrpc: '2.0'
  readonly id: string | number | null
  readonly result?: unknown
  readonly error?: { readonly code: number; readonly message: string } | undefined
}

async function runMcpChainCompare(options: {
  readonly studio: StudioConnection
  readonly runtime: StudioRuntime
  readonly redactor: Redactor
  readonly root: string
  readonly udoType: StudioUdoType
  readonly chainEnvs: readonly string[]
  readonly targetEndpoint: string | undefined
  readonly maxDepth: number | undefined
  readonly strictReadiness: boolean
  readonly sample: boolean
  readonly overlayPolicy: OverlayPolicy | undefined
}) {
  const targets: StudioConnection[] = []
  try {
    for (const env of options.chainEnvs) {
      const conn = await openStudio({
        sample: options.sample,
        runtime: options.runtime,
        redactor: options.redactor,
        targetEnvironment: env,
        targetEndpoint: options.targetEndpoint,
      })
      if (!options.sample) {
        verifyLiveCompareConnection(options.studio, conn, env)
      }
      targets.push(conn)
    }
    const chain = await compareEnvironmentChain({
      stages: [options.studio.client, ...targets.map((t) => t.client)],
      rootUdoType: options.udoType,
      rootOmwObjectName: options.root,
      maxDepth: options.maxDepth,
      strictReadiness: options.strictReadiness,
    })
    const stageOverlays =
      options.overlayPolicy !== undefined
        ? chain.hops.map((hop) => applyOverlayPolicyToComparison(hop, options.overlayPolicy))
        : undefined
    return {
      payload: {
        ...chain,
        ...(stageOverlays !== undefined
          ? {
              stageOverlays,
              hasUnexpectedDrift: stageOverlays.some((o) => o.hasUnexpectedDrift),
            }
          : {}),
        targetConnections: targets.map((t) => t.connection),
      },
    }
  } finally {
    await Promise.all(targets.map((t) => t.disconnect().catch(() => undefined)))
  }
}

function parseOptionalOverlayArg(rawPolicy: unknown): OverlayPolicy | undefined {
  if (rawPolicy === undefined) {
    return undefined
  }
  return parseOverlayPolicy(rawPolicy)
}

const SAMPLE_PROPERTY = {
  type: 'boolean',
  description: 'Use built-in sample data instead of the live Studio connection.',
} as const

const TOOLS = [
  {
    name: 'orch_list_catalog',
    description: 'Lists JD Edwards UDOs in the live or sample Orchestrator Studio catalog.',
    inputSchema: {
      type: 'object',
      properties: {
        componentId: {
          type: 'string',
          description: 'Optional UDO family (e.g. orchestration, logic_extension, custom_request).',
        },
        all: {
          type: 'boolean',
          description:
            'When true, lists UDOs across all 19 Studio component families with coverage.',
        },
        sample: SAMPLE_PROPERTY,
      },
    },
  },
  {
    name: 'orch_inventory',
    description:
      'Summarizes the entire Orchestrator Studio estate across all 19 UDO families with read-coverage reporting.',
    inputSchema: { type: 'object', properties: { sample: SAMPLE_PROPERTY } },
  },
  {
    name: 'orch_callers',
    description:
      'Scans the Studio estate reverse-dependency index to answer "Who calls this UDO?" with coverage status.',
    inputSchema: {
      type: 'object',
      required: ['omwObjectName'],
      properties: {
        omwObjectName: { type: 'string' },
        udoType: { type: 'string', description: 'Optional UDO type (default ORCH).' },
        sample: SAMPLE_PROPERTY,
      },
    },
  },
  {
    name: 'orch_footprint',
    description:
      'Extracts all JD Edwards tables, forms, views, reports, business functions, and connectors touched by a UDO.',
    inputSchema: {
      type: 'object',
      required: ['omwObjectName'],
      properties: {
        omwObjectName: { type: 'string' },
        udoType: { type: 'string', description: 'Optional UDO type (default ORCH).' },
        sample: SAMPLE_PROPERTY,
      },
    },
  },
  {
    name: 'orch_impact',
    description:
      'Builds a multi-family impact map, evidence-backed trail stops, and exportable manual-check Markdown checklist for a UDO.',
    inputSchema: {
      type: 'object',
      required: ['omwObjectName'],
      properties: {
        omwObjectName: { type: 'string' },
        udoType: { type: 'string', description: 'Optional UDO type (default ORCH).' },
        focusStepId: {
          type: 'string',
          description: 'Optional step ID to trace downstream impact.',
        },
        sample: SAMPLE_PROPERTY,
      },
    },
  },
  {
    name: 'orch_analyze_graph',
    description:
      'Compiles a JDE Orchestration JSON metadata object to XState v6, checking cycles, reachability, and execution paths.',
    inputSchema: {
      type: 'object',
      required: ['metaData'],
      properties: {
        omwObjectName: { type: 'string' },
        metaData: { type: 'object' },
      },
    },
  },
  {
    name: 'orch_lint_groovy',
    description:
      'Runs static JDE AIS JVM safety, delimiter, and inputMap/returnMap contract analysis on a Groovy script.',
    inputSchema: {
      type: 'object',
      required: ['script'],
      properties: {
        script: { type: 'string' },
        mode: { type: 'string', enum: ['custom_request', 'rule'] },
      },
    },
  },
  {
    name: 'orch_simulate_lex',
    description:
      'Runs the strict-CSP local Logic Extension simulator over a LogicExtension metaData object and input values.',
    inputSchema: {
      type: 'object',
      required: ['metaData'],
      properties: {
        metaData: { type: 'object' },
        inputs: { type: 'object' },
      },
    },
  },
  {
    name: 'orch_compare_envs',
    description:
      'Compares any UDO family and its recursive dependency closure across two environments or a multi-stage chain (e.g. DV → PY → PD), same or different AIS hosts, with CNC Markdown diff output.',
    inputSchema: {
      type: 'object',
      required: ['rootOmwObjectName'],
      properties: {
        rootOmwObjectName: { type: 'string' },
        udoType: { type: 'string', description: 'UDO type (default ORCH; supports any family).' },
        targetEnv: {
          type: 'string',
          description: 'Target environment code (e.g. JPY920, JPD920).',
        },
        targetEndpoint: {
          type: 'string',
          description: 'Optional separate HTTPS AIS server URL for the target environment.',
        },
        chainEnvs: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional ordered target environments for multi-stage chain comparison (e.g. ["JPY920","JPD920"]).',
        },
        maxDepth: {
          type: 'number',
          description: 'Dependency traversal depth cap (0-16, default 4).',
        },
        strictReadiness: {
          type: 'boolean',
          description:
            'When true, missing-in-target objects and unshared PD sources fail readyToPromote closed.',
        },
        overlayPolicy: {
          type: 'object',
          description:
            'Optional version 1 OverlayPolicy ({ version: 1, name, rules }) classifying expected environment differences separately from unexpected drift.',
        },
        sample: SAMPLE_PROPERTY,
      },
    },
  },
  {
    name: 'orch_synthesize_blueprint',
    description:
      'Synthesizes a schema-grounded JDE Orchestration + Logic Extension + Groovy blueprint from plain English and auto-verifies it.',
    inputSchema: {
      type: 'object',
      required: ['prompt'],
      properties: { prompt: { type: 'string' }, sample: SAMPLE_PROPERTY },
    },
  },
  {
    name: 'orch_verify_workspace',
    description:
      'Runs the 4-stage PR Quality Gate (XState graph, Groovy safety, LEX simulation, Stack drift) over all loaded UDOs.',
    inputSchema: { type: 'object', properties: { sample: SAMPLE_PROPERTY } },
  },
] as const

function okText(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  }
}

type ToolPayload = object

/** Tools that only analyze their arguments: no connection, no credentials. */
const LOCAL_TOOLS: Readonly<Record<string, (args: Record<string, unknown>) => ToolPayload>> = {
  orch_analyze_graph(args) {
    const meta = (args['metaData'] ?? {}) as Record<string, unknown>
    const omw = typeof args['omwObjectName'] === 'string' ? args['omwObjectName'] : 'ORCH_MCP'
    const doc = parseOrchestrationMetadata(meta, { omwObjectName: omw })
    const analysis = analyzeOrchestrationGraph(doc)
    return {
      name: doc.name,
      isAcyclic: analysis.isAcyclic,
      cycleCount: analysis.cycleCount,
      unreachableStepIds: analysis.unreachableStepIds,
      executionPaths: analysis.executionScenarios.length,
      mermaidFlowchart: analysis.mermaidFlowchart,
    }
  },
  orch_lint_groovy(args) {
    const script = typeof args['script'] === 'string' ? args['script'] : ''
    const mode = args['mode'] === 'rule' ? 'rule' : 'custom_request'
    return analyzeJdeGroovyScript(script, mode)
  },
  orch_simulate_lex(args) {
    const meta = (args['metaData'] ?? {}) as Record<string, unknown>
    const parsed = parseComponentDocument('logic_extension', meta, 'LEX_MCP')
    if (!parsed || parsed.kind !== 'logic_extension') {
      throw new Error('Invalid Logic Extension metadata.')
    }
    const inputs = (args['inputs'] ?? {}) as Record<string, unknown>
    return simulateLogicExtension(parsed as LogicExtensionDoc, inputs)
  },
}

interface StudioCall {
  readonly args: Record<string, unknown>
  readonly studio: StudioConnection
  readonly runtime: StudioRuntime
  readonly redactor: Redactor
}

interface StudioReply {
  readonly payload: ToolPayload
  readonly isError?: boolean
}

/** Makes the reads the blueprint synthesizer tolerates visible to the caller. */
function recordReadFailures(client: StudioReadClient, failures: unknown[]): StudioReadClient {
  const record = <T>(read: Promise<T>): Promise<T> =>
    read.catch((caught: unknown) => {
      failures.push(caught)
      throw caught
    })
  return {
    ...client,
    getTableOrViewSchema: (table) => record(client.getTableOrViewSchema(table)),
    getApplicationForms: (app) => record(client.getApplicationForms(app)),
    getFormSpecs: (form, version, mode) => record(client.getFormSpecs(form, version, mode)),
  }
}

function parseMcpUdoType(raw: unknown): StudioUdoType {
  if (raw === undefined) {
    return 'ORCH'
  }
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error('udoType must be a non-empty string.')
  }
  const upper = raw.trim().toUpperCase()
  const match = STUDIO_COMPONENTS.find((c) => c.udoType === upper)
  if (!match) {
    throw new Error(`Unknown udoType ${JSON.stringify(raw)}.`)
  }
  return match.udoType
}

function parseMaxDepth(raw: unknown): number | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 && raw <= 16) {
    return raw
  }
  throw new Error('maxDepth must be an integer between 0 and 16.')
}

function parseCompareArgs(args: Record<string, unknown>) {
  const root = args['rootOmwObjectName']
  if (typeof root !== 'string' || root.trim() === '') {
    throw new Error('rootOmwObjectName is required.')
  }
  const udoType = parseMcpUdoType(args['udoType'])
  const rawTargetEnv = args['targetEnv'] ?? 'JPY920'
  if (typeof rawTargetEnv !== 'string' || !/^[A-Za-z0-9_-]+$/.test(rawTargetEnv.trim())) {
    throw new Error('targetEnv must be a valid EnterpriseOne environment code.')
  }
  const rawEndpoint = args['targetEndpoint']
  const targetEndpoint =
    typeof rawEndpoint === 'string' && rawEndpoint.trim() !== '' ? rawEndpoint.trim() : undefined
  const maxDepth = parseMaxDepth(args['maxDepth'])
  const strictReadiness = args['strictReadiness'] === true
  const rawChain = args['chainEnvs']
  const chainEnvs = Array.isArray(rawChain)
    ? rawChain
        .filter((e): e is string => typeof e === 'string' && e.trim() !== '')
        .map((e) => e.trim())
    : []
  return {
    root: root.trim(),
    udoType,
    targetEnv: rawTargetEnv.trim(),
    targetEndpoint,
    maxDepth,
    strictReadiness,
    chainEnvs,
  }
}

function verifyLiveCompareConnection(
  source: StudioConnection,
  target: StudioConnection,
  requestedTargetEnv: string,
): void {
  const sourceEnv = source.connection.environment.trim().toUpperCase()
  const targetEnv = target.connection.environment.trim().toUpperCase()
  if (source.connection.environmentConfirmed !== true) {
    throw new Error(
      'Cannot compare environments until JD Edwards confirms the source environment. Set E1_STUDIO_PASSWORD instead of a pre-issued token.',
    )
  }
  if (target.connection.environmentConfirmed !== true) {
    throw new Error(
      `Cannot compare environments until JD Edwards confirms target environment ${requestedTargetEnv}.`,
    )
  }
  if (sourceEnv === targetEnv && source.connection.origin === target.connection.origin) {
    throw new Error(
      `Source and target both resolve to ${sourceEnv} on ${source.connection.origin}. Choose a different targetEnv or targetEndpoint to compare environments.`,
    )
  }
}

const STUDIO_TOOLS: Readonly<Record<string, (call: StudioCall) => Promise<StudioReply>>> = {
  async orch_list_catalog({ args, studio }) {
    if (args['all'] === true) {
      const families = STUDIO_COMPONENTS.map((desc) => desc.id)
      const { trees, coverage, complete } = await readCatalog(studio.client, families)
      return { payload: { items: trees.flatMap((t) => t.items), coverage }, isError: !complete }
    }
    const wanted = args['componentId'] ?? 'orchestration'
    const family = STUDIO_COMPONENTS.find((desc) => desc.id === wanted)
    if (!family) {
      throw new Error(`Unknown componentId ${JSON.stringify(wanted)}.`)
    }
    const { trees, coverage, complete } = await readCatalog(studio.client, [family.id])
    const items = trees.flatMap((tree) => tree.items)
    return { payload: { items, coverage }, isError: !complete }
  },
  async orch_inventory({ studio }) {
    const families = STUDIO_COMPONENTS.map((desc) => desc.id)
    const { trees, coverage, complete } = await readCatalog(studio.client, families)
    const countsByFamily = Object.fromEntries(trees.map((t) => [t.componentId, t.items.length]))
    const totalUdos = trees.reduce((sum, t) => sum + t.items.length, 0)
    const incompleteFamilies = coverage.filter((c) => c.diagnostic !== '').map((c) => c.scope)
    return {
      payload: { totalUdos, countsByFamily, incompleteFamilies, coverage },
      isError: !complete,
    }
  },
  async orch_callers({ args, studio }) {
    const omwObjectName =
      typeof args['omwObjectName'] === 'string' ? args['omwObjectName'].trim() : ''
    if (omwObjectName === '') {
      throw new Error('omwObjectName is required.')
    }
    const udoType = parseMcpUdoType(args['udoType'])
    const engine = createUnderstandEngine(studio.client, { environment: studio.client.environment })
    const res = await engine.callers({ udoType, omwObjectName })
    const complete = res.incompleteFamilies.length === 0 && res.incompleteDependencies.length === 0
    return {
      payload: res,
      isError: !complete,
    }
  },
  async orch_footprint({ args, studio }) {
    const omwObjectName =
      typeof args['omwObjectName'] === 'string' ? args['omwObjectName'].trim() : ''
    if (omwObjectName === '') {
      throw new Error('omwObjectName is required.')
    }
    const udoType = parseMcpUdoType(args['udoType'])
    const engine = createUnderstandEngine(studio.client, { environment: studio.client.environment })
    const res = await engine.footprint({ udoType, omwObjectName })
    return {
      payload: {
        omwObjectName,
        name: res.name,
        fingerprint: res.fingerprint,
        footprint: res.footprint,
        risk: res.risk,
        mustReadOnly: res.mustReadOnly,
        provenance: res.provenance,
        readDeniedUdos: res.readDeniedUdos,
        coverage: res.coverage,
      },
      isError: res.coverage.some((c) => c.diagnostic !== ''),
    }
  },
  async orch_impact({ args, studio }) {
    const omwObjectName =
      typeof args['omwObjectName'] === 'string' ? args['omwObjectName'].trim() : ''
    if (omwObjectName === '') {
      throw new Error('omwObjectName is required.')
    }
    const udoType = parseMcpUdoType(args['udoType'])
    const focusStepId =
      typeof args['focusStepId'] === 'string' && args['focusStepId'].trim() !== ''
        ? args['focusStepId'].trim()
        : undefined
    const engine = createUnderstandEngine(studio.client, { environment: studio.client.environment })
    const res = await engine.impact({ udoType, omwObjectName }, { focusStepId })
    return {
      payload: {
        map: res.map,
        manualChecklistMarkdown: res.manualChecklistMarkdown,
        callers: res.callers,
        unscannedExternalCallers: res.unscannedExternalCallers,
        provenance: res.provenance,
        mustReadOnly: res.mustReadOnly,
        coverage: res.coverage,
      },
      isError: res.coverage.some((c) => c.diagnostic !== ''),
    }
  },
  async orch_compare_envs({ args, studio, runtime, redactor }) {
    const { root, udoType, targetEnv, targetEndpoint, maxDepth, strictReadiness, chainEnvs } =
      parseCompareArgs(args)
    const parsedOverlayPolicy = parseOptionalOverlayArg(args['overlayPolicy'])
    const sample = studio.provenance === 'sample'
    if (chainEnvs.length > 0) {
      return runMcpChainCompare({
        studio,
        runtime,
        redactor,
        root,
        udoType,
        chainEnvs,
        targetEndpoint,
        maxDepth,
        strictReadiness,
        sample,
        overlayPolicy: parsedOverlayPolicy,
      })
    }
    if (!sample) {
      if (studio.connection.environmentConfirmed !== true) {
        throw new Error(
          'Cannot compare environments until JD Edwards confirms the source environment. Set E1_STUDIO_PASSWORD instead of a pre-issued token.',
        )
      }
      const sourceEnv = studio.connection.environment.trim().toUpperCase()
      const hasDistinctTargetHost =
        targetEndpoint !== undefined || Boolean(runtime.env['E1_STUDIO_TARGET_URL']?.trim())
      if (!hasDistinctTargetHost && sourceEnv === targetEnv.trim().toUpperCase()) {
        throw new Error(
          `Source and target both resolve to ${sourceEnv}. Choose a different targetEnv or targetEndpoint to compare environments.`,
        )
      }
    }
    const target = await openStudio({
      sample,
      runtime,
      redactor,
      targetEnvironment: targetEnv,
      targetEndpoint,
    })
    try {
      if (!sample) {
        verifyLiveCompareConnection(studio, target, targetEnv)
      }
      const comparison = await compareEnvironmentClosure({
        sourceClient: studio.client,
        targetClient: target.client,
        rootUdoType: udoType,
        rootOmwObjectName: root,
        maxDepth,
        strictReadiness,
      })
      const overlay =
        parsedOverlayPolicy !== undefined
          ? applyOverlayPolicyToComparison(comparison, parsedOverlayPolicy)
          : undefined
      return {
        payload: {
          ...comparison,
          ...(overlay !== undefined ? { overlay } : {}),
          cncReportMarkdown: formatCncCompareReportMarkdown(comparison),
          targetConnection: target.connection,
        },
      }
    } finally {
      await target.disconnect()
    }
  },
  async orch_synthesize_blueprint({ args, studio }) {
    const prompt = typeof args['prompt'] === 'string' ? args['prompt'] : ''
    const failures: unknown[] = []
    const client = recordReadFailures(studio.client, failures)
    const blueprint = await synthesizeOrchestrationBlueprint(prompt, client)
    if (failures.length > 0) {
      throw failures[0]
    }
    return { payload: blueprint }
  },
  async orch_verify_workspace({ studio }) {
    const families = STUDIO_COMPONENTS.map((desc) => desc.id)
    const { trees, coverage, complete } = await readCatalog(studio.client, families)
    const records: GitUdoRecord[] = []
    for (const { componentId, items } of trees) {
      for (const item of items) {
        const udo = await studio.client.getSingleUdo(item.udoType, item.omwObjectName)
        records.push({ componentId, udo })
      }
    }
    const report = verifyOrchestratorWorkspace({ records })
    return { payload: { ...report, ok: report.ok && complete, coverage }, isError: !complete }
  },
}

function resolveSample(args: Record<string, unknown>, options: OrchestratorMcpOptions): boolean {
  const asked = args['sample']
  if (asked === undefined) {
    return options.sample === true || options.env['RONDO_ORCH_SAMPLE'] === '1'
  }
  if (typeof asked !== 'boolean') {
    throw new Error('sample must be true or false.')
  }
  return asked
}

async function runStudioTool(
  handler: (call: StudioCall) => Promise<StudioReply>,
  args: Record<string, unknown>,
  options: OrchestratorMcpOptions,
): Promise<unknown> {
  const redactor = createRedactor()
  let sample = false
  let studio: StudioConnection
  try {
    sample = resolveSample(args, options)
    studio = await openStudio({ sample, runtime: options, redactor })
  } catch (caught: unknown) {
    const provenance = sample ? 'sample' : 'live'
    return okText({ error: redactor.message(caught), provenance }, true)
  }
  const reply = await handler({ args, studio, runtime: options, redactor }).catch(
    (caught: unknown): StudioReply => ({
      payload: { error: redactor.message(caught) },
      isError: true,
    }),
  )
  const disconnectError = await studio.disconnect().then(
    () => undefined,
    (caught: unknown) => redactor.message(caught),
  )
  const { provenance, connection } = studio
  return okText(
    { ...reply.payload, provenance, connection, disconnectError },
    reply.isError === true || disconnectError !== undefined,
  )
}

function runLocalTool(
  handler: (args: Record<string, unknown>) => ToolPayload,
  args: Record<string, unknown>,
): unknown {
  const stamp = localStamp('local-input')
  try {
    return okText({ ...handler(args), ...stamp })
  } catch (caught: unknown) {
    return okText({ error: createRedactor().message(caught), ...stamp }, true)
  }
}

async function runToolCall(
  name: string,
  args: Record<string, unknown>,
  options: OrchestratorMcpOptions,
): Promise<unknown> {
  const local = LOCAL_TOOLS[name]
  if (local) {
    return runLocalTool(local, args)
  }
  const studio = STUDIO_TOOLS[name]
  if (studio) {
    return runStudioTool(studio, args, options)
  }
  return okText({ error: `Unknown tool "${name}".`, ...localStamp('local-input') }, true)
}

export async function handleOrchestratorMcpRequest(
  req: OrchestratorMcpRequest,
  options: OrchestratorMcpOptions = { env: process.env },
): Promise<OrchestratorMcpResponse> {
  const id = req.id ?? null
  try {
    if (req.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          serverInfo: { name: 'e1-orchestrator-mcp', version: '1.0.0' },
          capabilities: { tools: {} },
        },
      }
    }
    if (req.method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
    }
    if (req.method === 'tools/call') {
      const params = req.params ?? {}
      const name = typeof params['name'] === 'string' ? params['name'] : ''
      const args =
        params['arguments'] && typeof params['arguments'] === 'object'
          ? (params['arguments'] as Record<string, unknown>)
          : {}
      return { jsonrpc: '2.0', id, result: await runToolCall(name, args, options) }
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    }
  } catch (caught: unknown) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: caught instanceof Error ? caught.message : String(caught) },
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const options = { env: loadCliStudioEnv(), sample: process.argv.includes('--sample') }
  const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) {
      return
    }
    void (async () => {
      try {
        const req = JSON.parse(trimmed) as OrchestratorMcpRequest
        const res = await handleOrchestratorMcpRequest(req, options)
        process.stdout.write(`${JSON.stringify(res)}\n`)
      } catch (caught: unknown) {
        const errRes: OrchestratorMcpResponse = {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32700,
            message: caught instanceof Error ? caught.message : 'Parse error',
          },
        }
        process.stdout.write(`${JSON.stringify(errRes)}\n`)
      }
    })()
  })
}
