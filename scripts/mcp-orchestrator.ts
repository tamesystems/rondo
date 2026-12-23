import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

import {
  analyzeJdeGroovyScript,
  analyzeOrchestrationGraph,
  compareEnvironmentClosure,
  parseComponentDocument,
  parseOrchestrationMetadata,
  simulateLogicExtension,
  STUDIO_COMPONENTS,
  synthesizeOrchestrationBlueprint,
  verifyOrchestratorWorkspace,
  type GitUdoRecord,
  type LogicExtensionDoc,
  type StudioReadClient,
} from '../packages/rondo-orchestrator/src/core.ts'
import {
  createRedactor,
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
      'Compares a UDO and its recursive dependency closure between the connected environment and JPY920/JPD920.',
    inputSchema: {
      type: 'object',
      required: ['rootOmwObjectName'],
      properties: {
        rootOmwObjectName: { type: 'string' },
        targetEnv: { type: 'string', enum: ['JPY920', 'JPD920'] },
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

function parseCompareArgs(args: Record<string, unknown>) {
  const root = args['rootOmwObjectName']
  if (typeof root !== 'string' || root.trim() === '') {
    throw new Error('rootOmwObjectName is required.')
  }
  const targetEnv = args['targetEnv'] ?? 'JPY920'
  if (targetEnv !== 'JPY920' && targetEnv !== 'JPD920') {
    throw new Error('targetEnv must be JPY920 or JPD920.')
  }
  return { root, targetEnv: targetEnv as 'JPY920' | 'JPD920' }
}

const STUDIO_TOOLS: Readonly<Record<string, (call: StudioCall) => Promise<StudioReply>>> = {
  async orch_list_catalog({ args, studio }) {
    const wanted = args['componentId'] ?? 'orchestration'
    const family = STUDIO_COMPONENTS.find((desc) => desc.id === wanted)
    if (!family) {
      throw new Error(`Unknown componentId ${JSON.stringify(wanted)}.`)
    }
    const { trees, coverage, complete } = await readCatalog(studio.client, [family.id])
    const items = trees.flatMap((tree) => tree.items)
    return { payload: { items, coverage }, isError: !complete }
  },
  async orch_compare_envs({ args, studio, runtime, redactor }) {
    const { root, targetEnv } = parseCompareArgs(args)
    const sample = studio.provenance === 'sample'
    const sourceEnv = studio.connection.environment.trim().toUpperCase()
    if (!sample) {
      if (studio.connection.environmentConfirmed !== true) {
        throw new Error(
          'Cannot compare environments until JD Edwards confirms the source environment. Set E1_STUDIO_PASSWORD instead of a pre-issued token.',
        )
      }
      if (sourceEnv === targetEnv.trim().toUpperCase()) {
        throw new Error(
          `Source and target both resolve to ${sourceEnv}. Choose a different targetEnv to compare environments.`,
        )
      }
    }
    const target = await openStudio({ sample, runtime, redactor, targetEnvironment: targetEnv })
    try {
      if (!sample) {
        const resolvedTargetEnv = target.connection.environment.trim().toUpperCase()
        if (target.connection.environmentConfirmed !== true) {
          throw new Error(
            `Cannot compare environments until JD Edwards confirms target environment ${targetEnv}.`,
          )
        }
        if (sourceEnv === resolvedTargetEnv) {
          throw new Error(
            `Source and target both resolve to ${sourceEnv}. Choose a different targetEnv to compare environments.`,
          )
        }
      }
      const comparison = await compareEnvironmentClosure({
        sourceClient: studio.client,
        targetClient: target.client,
        rootUdoType: 'ORCH',
        rootOmwObjectName: root,
      })
      return { payload: { ...comparison, targetConnection: target.connection } }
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
  const options = { env: process.env, sample: process.argv.includes('--sample') }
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
