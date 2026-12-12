import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

import {
  analyzeJdeGroovyScript,
  analyzeOrchestrationGraph,
  compareEnvironmentClosure,
  createOfflineStudioClient,
  createOfflineTargetEnvClient,
  parseComponentDocument,
  parseOrchestrationMetadata,
  simulateLogicExtension,
  STUDIO_COMPONENTS,
  synthesizeOrchestrationBlueprint,
  verifyOrchestratorWorkspace,
  type GitUdoRecord,
  type LogicExtensionDoc,
  type StudioComponentId,
} from '../packages/rondo-orchestrator/src/core.ts'

// Zero-dependency local MCP server (JSON-RPC 2.0 over stdio) for JD Edwards Orchestrator Studio.
// Run with `pnpm run mcp:orchestrator` or point any coding agent at `node scripts/mcp-orchestrator.ts`.

export interface OrchestratorMcpRequest {
  readonly jsonrpc?: string | undefined
  readonly id?: string | number | null | undefined
  readonly method: string
  readonly params?: Record<string, unknown> | undefined
}

export interface OrchestratorMcpResponse {
  readonly jsonrpc: '2.0'
  readonly id: string | number | null
  readonly result?: unknown
  readonly error?: { readonly code: number; readonly message: string } | undefined
}

const TOOLS = [
  {
    name: 'orch_list_catalog',
    description: 'Lists JD Edwards UDOs in the connected or offline Orchestrator Studio catalog.',
    inputSchema: {
      type: 'object',
      properties: {
        componentId: {
          type: 'string',
          description: 'Optional UDO family (e.g. orchestration, logic_extension, custom_request).',
        },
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
      'Compares a UDO and its recursive dependency closure between JDV920 and JPY920/JPD920.',
    inputSchema: {
      type: 'object',
      required: ['rootOmwObjectName'],
      properties: {
        rootOmwObjectName: { type: 'string' },
        targetEnv: { type: 'string', enum: ['JPY920', 'JPD920'] },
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
      properties: { prompt: { type: 'string' } },
    },
  },
  {
    name: 'orch_verify_workspace',
    description:
      'Runs the 4-stage PR Quality Gate (XState graph, Groovy safety, LEX simulation, Stack drift) over all loaded UDOs.',
    inputSchema: { type: 'object', properties: {} },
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

type McpToolHandler = (args: Record<string, unknown>) => Promise<unknown>

const TOOL_HANDLERS: Readonly<Record<string, McpToolHandler>> = {
  async orch_list_catalog(args) {
    const client = createOfflineStudioClient()
    const compId = (
      typeof args['componentId'] === 'string' ? args['componentId'] : 'orchestration'
    ) as StudioComponentId
    return okText(await client.listComponentTree(compId))
  },
  async orch_analyze_graph(args) {
    const meta = (args['metaData'] ?? {}) as Record<string, unknown>
    const omw = typeof args['omwObjectName'] === 'string' ? args['omwObjectName'] : 'ORCH_MCP'
    const doc = parseOrchestrationMetadata(meta, { omwObjectName: omw })
    const analysis = analyzeOrchestrationGraph(doc)
    return okText({
      name: doc.name,
      isAcyclic: analysis.isAcyclic,
      cycleCount: analysis.cycleCount,
      unreachableStepIds: analysis.unreachableStepIds,
      executionPaths: analysis.executionScenarios.length,
      mermaidFlowchart: analysis.mermaidFlowchart,
    })
  },
  async orch_lint_groovy(args) {
    const script = typeof args['script'] === 'string' ? args['script'] : ''
    const mode = args['mode'] === 'rule' ? 'rule' : 'custom_request'
    return okText(analyzeJdeGroovyScript(script, mode))
  },
  async orch_simulate_lex(args) {
    const meta = (args['metaData'] ?? {}) as Record<string, unknown>
    const parsed = parseComponentDocument('logic_extension', meta, 'LEX_MCP')
    if (!parsed || parsed.kind !== 'logic_extension') {
      return okText('Invalid Logic Extension metadata.', true)
    }
    const inputs = (args['inputs'] ?? {}) as Record<string, unknown>
    return okText(simulateLogicExtension(parsed as LogicExtensionDoc, inputs))
  },
  async orch_compare_envs(args) {
    const client = createOfflineStudioClient()
    const omw =
      typeof args['rootOmwObjectName'] === 'string' ? args['rootOmwObjectName'] : 'ORCH_260101001'
    const targetEnv = args['targetEnv'] === 'JPD920' ? 'JPD920' : 'JPY920'
    return okText(
      await compareEnvironmentClosure({
        sourceClient: client,
        targetClient: createOfflineTargetEnvClient(targetEnv),
        rootUdoType: 'ORCH',
        rootOmwObjectName: omw,
      }),
    )
  },
  async orch_synthesize_blueprint(args) {
    const client = createOfflineStudioClient()
    const prompt = typeof args['prompt'] === 'string' ? args['prompt'] : ''
    return okText(await synthesizeOrchestrationBlueprint(prompt, client))
  },
  async orch_verify_workspace() {
    const client = createOfflineStudioClient()
    const records: GitUdoRecord[] = []
    for (const desc of STUDIO_COMPONENTS) {
      const items = await client.listComponentTree(desc.id)
      for (const item of items) {
        const single = await client.getSingleUdo(item.udoType, item.omwObjectName)
        records.push({ componentId: desc.id, udo: single })
      }
    }
    return okText(verifyOrchestratorWorkspace({ records }))
  },
}

async function runToolCall(name: string, args: Record<string, unknown>): Promise<unknown> {
  const handler = TOOL_HANDLERS[name]
  if (!handler) {
    return okText(`Unknown tool "${name}".`, true)
  }
  return handler(args)
}

export async function handleOrchestratorMcpRequest(
  req: OrchestratorMcpRequest,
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
      return { jsonrpc: '2.0', id, result: await runToolCall(name, args) }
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
  const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) {
      return
    }
    void (async () => {
      try {
        const req = JSON.parse(trimmed) as OrchestratorMcpRequest
        const res = await handleOrchestratorMcpRequest(req)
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
