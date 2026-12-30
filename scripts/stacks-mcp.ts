import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

import {
  createFaultyJournalStore,
  createMemoryJournalStore,
} from '../packages/durable-effects/src/testing.ts'
import {
  applyStackPatch,
  buildStackCatalogPrompt,
  createStarterStack,
  detectReplyShape,
  exportJdeApprovalWorkflowBlueprint,
  generateBaselineStackSuite,
  hasLintErrors,
  lintStackSpec,
  parseStackPatch,
  parseStackSpec,
  parseStackTestSuite,
  preflightStackSpecForPublishAsync,
  runStackTestSuite,
  toDetectedTableColumns,
  type StackSpec,
} from '../packages/rondo-stacks/src/core.ts'

// Lightweight, zero-dependency local MCP server (JSON-RPC 2.0 over stdio) for E1 Stacks.
// Run with `pnpm run mcp:stacks` or point any MCP-capable coding agent at `node scripts/stacks-mcp.ts`.

export interface JsonRpcRequest {
  readonly jsonrpc?: string | undefined
  readonly id?: string | number | null | undefined
  readonly method: string
  readonly params?: Record<string, unknown> | undefined
}

export interface JsonRpcResponse {
  readonly jsonrpc: '2.0'
  readonly id: string | number | null
  readonly result?: unknown
  readonly error?: { readonly code: number; readonly message: string } | undefined
}

interface McpToolDef {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}

const TOOLS: readonly McpToolDef[] = [
  {
    name: 'stacks_catalog_prompt',
    description:
      'Returns the up-to-date E1 Stacks authoring prompt (schema, rules, and optional current StackSpec).',
    inputSchema: {
      type: 'object',
      properties: {
        currentSpec: { type: 'object', description: 'Optional current StackSpec JSON to include.' },
      },
    },
  },
  {
    name: 'stacks_create_starter',
    description: 'Creates a validated starter StackSpec from an orchestration name and inputs.',
    inputSchema: {
      type: 'object',
      required: ['orchestrationName', 'title', 'mode'],
      properties: {
        orchestrationName: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        mode: { type: 'string', enum: ['query', 'mutation'] },
        inputs: { type: 'array', items: { type: 'string' } },
        resultPath: { type: 'string' },
      },
    },
  },
  {
    name: 'stacks_lint',
    description: 'Validates a StackSpec JSON and returns all safety preflight errors and warnings.',
    inputSchema: {
      type: 'object',
      required: ['spec'],
      properties: { spec: { type: 'object' } },
    },
  },
  {
    name: 'stacks_apply_patches',
    description:
      'Applies an ordered list of StackPatch operations to a StackSpec and returns the updated spec + lint findings.',
    inputSchema: {
      type: 'object',
      required: ['spec', 'patches'],
      properties: {
        spec: { type: 'object' },
        patches: { type: 'array', items: { type: 'object' } },
      },
    },
  },
  {
    name: 'stacks_explain_spec',
    description:
      'Produces a concise plain-English summary of cards, orchestrations, and safety checks.',
    inputSchema: {
      type: 'object',
      required: ['spec'],
      properties: { spec: { type: 'object' } },
    },
  },
  {
    name: 'stacks_infer_reply',
    description:
      'Inspects a sample JD Edwards AIS JSON reply to infer its rowset resultPath, column labels, and display formats (keeping leading-zero JDE IDs as text).',
    inputSchema: {
      type: 'object',
      required: ['reply'],
      properties: {
        reply: { description: 'Sample JSON object returned by a JD Edwards orchestration.' },
      },
    },
  },
  {
    name: 'stacks_export_approval_workflow',
    description:
      'Compiles a declarative spec.approvals policy into a native JD Edwards Workflow & Orchestrator Notification blueprint JSON.',
    inputSchema: {
      type: 'object',
      required: ['spec', 'policyId'],
      properties: {
        spec: { type: 'object', description: 'StackSpec JSON containing spec.approvals.' },
        policyId: { type: 'string', description: 'Approval policy ID under spec.approvals.' },
      },
    },
  },
  {
    name: 'stacks_generate_suite',
    description:
      'Generates the deterministic baseline StackTestSuite: one case per card plus every mutation against success, failure, unknown, and timeout replies.',
    inputSchema: {
      type: 'object',
      required: ['spec'],
      properties: { spec: { type: 'object' }, seed: { type: 'integer' } },
    },
  },
  {
    name: 'stacks_run_suite',
    description:
      'Runs a StackTestSuite (or the generated baseline) headlessly in a simulated StackSession over a fault-injectable journal and returns case diagnostics, behavioral coverage, and invariant verdicts.',
    inputSchema: {
      type: 'object',
      required: ['spec'],
      properties: {
        spec: { type: 'object' },
        suite: {
          type: 'object',
          description: 'Optional StackTestSuite; defaults to the baseline.',
        },
      },
    },
  },
]

function textResult(payload: unknown, isError = false) {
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

function callCatalogPrompt(args: Record<string, unknown>) {
  if (args.currentSpec !== undefined) {
    const parsed = parseStackSpec(args.currentSpec)
    if (!parsed.ok) {
      return textResult({ error: parsed.errors.join(' ') }, true)
    }
    return textResult(buildStackCatalogPrompt({ currentSpec: parsed.spec }))
  }
  return textResult(buildStackCatalogPrompt())
}

function callCreateStarter(args: Record<string, unknown>) {
  const name = typeof args.orchestrationName === 'string' ? args.orchestrationName.trim() : ''
  const title = typeof args.title === 'string' ? args.title.trim() : ''
  const mode = args.mode === 'mutation' ? 'mutation' : 'query'
  if (name === '' || title === '') {
    return textResult({ error: 'orchestrationName and title are required.' }, true)
  }
  const inputNames = Array.isArray(args.inputs)
    ? args.inputs.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : []
  const spec = createStarterStack(
    {
      name,
      description: typeof args.description === 'string' ? args.description : '',
      inputFormat: 'JDE Standard',
      inputs: inputNames.map((n) => ({ name: n, type: 'String' })),
    },
    { mode, title },
  )
  return textResult({ spec, findings: lintStackSpec(spec) })
}

function callLint(args: Record<string, unknown>) {
  const parsed = parseStackSpec(args.spec)
  if (!parsed.ok) {
    return textResult({ valid: false, parseErrors: parsed.errors }, true)
  }
  const findings = lintStackSpec(parsed.spec)
  return textResult({ valid: !hasLintErrors(findings), findings })
}

function callApplyPatches(args: Record<string, unknown>) {
  const parsed = parseStackSpec(args.spec)
  if (!parsed.ok) {
    return textResult({ ok: false, errors: parsed.errors }, true)
  }
  if (!Array.isArray(args.patches)) {
    return textResult({ ok: false, errors: ['patches must be an array.'] }, true)
  }
  let working: StackSpec = parsed.spec
  for (let i = 0; i < args.patches.length; i += 1) {
    const parsedPatch = parseStackPatch(args.patches[i])
    if (!parsedPatch.ok) {
      return textResult({ ok: false, failedAt: i, errors: parsedPatch.errors }, true)
    }
    const res = applyStackPatch(working, parsedPatch.patch)
    if (!res.ok) {
      return textResult({ ok: false, failedAt: i, errors: res.errors }, true)
    }
    working = res.spec
  }
  const findings = lintStackSpec(working)
  return textResult({ ok: true, spec: working, hasErrors: hasLintErrors(findings), findings })
}

function callExplainSpec(args: Record<string, unknown>) {
  const parsed = parseStackSpec(args.spec)
  if (!parsed.ok) {
    return textResult({ error: parsed.errors.join(' ') }, true)
  }
  const spec = parsed.spec
  const findings = lintStackSpec(spec)
  const orchs = Object.entries(spec.orchestrations).map(
    ([k, b]) => `- ${k}: ${b.label} (${b.name}, ${b.mode})`,
  )
  const cards = spec.cards.map(
    (c) => `- ${c.title} (${c.id}): ${c.blocks.length} top-level block(s)`,
  )
  const resourceCount = Object.keys(spec.resources ?? {}).length
  const signalCount = Object.keys(spec.signals ?? {}).length
  const txCount = Object.keys(spec.transactions ?? {}).length
  const approvalCount = Object.keys(spec.approvals ?? {}).length
  const summary = [
    `Stack: ${spec.meta.title} (${spec.meta.id})`,
    `Cards (${spec.cards.length}):`,
    ...cards,
    `Orchestrations (${orchs.length}):`,
    ...orchs,
    `Phase 20 Primitives: ${resourceCount} resource(s), ${signalCount} signal(s), ${txCount} transaction(s), ${approvalCount} approval policy(ies).`,
    `Preflight: ${findings.filter((f) => f.severity === 'error').length} error(s), ${findings.filter((f) => f.severity === 'warning').length} warning(s).`,
  ].join('\n')
  return textResult(summary)
}

function callExportApprovalWorkflow(args: Record<string, unknown>) {
  const parsed = parseStackSpec(args.spec)
  if (!parsed.ok) {
    return textResult({ error: parsed.errors.join(' ') }, true)
  }
  const policyId = typeof args.policyId === 'string' ? args.policyId.trim() : ''
  const blueprint = exportJdeApprovalWorkflowBlueprint(parsed.spec, policyId)
  if (blueprint === undefined) {
    return textResult({ error: `Approval policy "${policyId}" was not found.` }, true)
  }
  return textResult(blueprint)
}

function callInferReply(args: Record<string, unknown>) {
  if (args.reply === undefined) {
    return textResult({ error: 'reply JSON object is required.' }, true)
  }
  const detected = detectReplyShape(args.reply)
  return textResult({
    ...detected,
    suggestedColumns: toDetectedTableColumns(detected.columns),
  })
}

function callGenerateSuite(args: Record<string, unknown>) {
  const parsed = parseStackSpec(args.spec)
  if (!parsed.ok) {
    return textResult({ error: parsed.errors.join(' ') }, true)
  }
  const seed = typeof args.seed === 'number' && Number.isInteger(args.seed) ? args.seed : undefined
  return textResult(generateBaselineStackSuite(parsed.spec, { seed }))
}

async function callRunSuite(args: Record<string, unknown>) {
  const parsed = parseStackSpec(args.spec)
  if (!parsed.ok) {
    return textResult({ error: parsed.errors.join(' ') }, true)
  }
  const parsedSuite =
    args.suite === undefined
      ? { ok: true as const, suite: generateBaselineStackSuite(parsed.spec) }
      : parseStackTestSuite(args.suite)
  if (!parsedSuite.ok) {
    return textResult({ error: parsedSuite.errors.join(' ') }, true)
  }
  const suite = parsedSuite.suite
  const report = await runStackTestSuite({
    spec: parsed.spec,
    suite,
    createJournalStore: () =>
      createFaultyJournalStore(createMemoryJournalStore({ durability: 'strict' }), {}),
  })
  return textResult(
    {
      ok: report.ok,
      seed: report.seed,
      coverage: report.coverage,
      invariants: report.invariants,
      cases: report.cases.map(({ id, ok, diagnostics }) => ({ id, ok, diagnostics })),
    },
    !report.ok,
  )
}

function invokeTool(name: string, args: Record<string, unknown>) {
  switch (name) {
    case 'stacks_catalog_prompt':
      return callCatalogPrompt(args)
    case 'stacks_create_starter':
      return callCreateStarter(args)
    case 'stacks_lint':
      return callLint(args)
    case 'stacks_apply_patches':
      return callApplyPatches(args)
    case 'stacks_explain_spec':
      return callExplainSpec(args)
    case 'stacks_infer_reply':
      return callInferReply(args)
    case 'stacks_export_approval_workflow':
      return callExportApprovalWorkflow(args)
    case 'stacks_generate_suite':
      return callGenerateSuite(args)
    case 'stacks_run_suite':
      return textResult({ error: 'stacks_run_suite runs asynchronously over stdio.' }, true)
    default:
      return undefined
  }
}

/** Handles a single MCP JSON-RPC 2.0 request cleanly (exported for unit tests). */
export function handleMcpRequest(request: JsonRpcRequest): JsonRpcResponse | undefined {
  const id = request.id ?? null
  if (request.method === 'notifications/initialized') {
    return undefined
  }
  if (request.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'e1-stacks-mcp', version: '1.0.0' },
      },
    }
  }
  if (request.method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
  }
  if (request.method === 'tools/call') {
    const toolName = typeof request.params?.name === 'string' ? request.params.name : ''
    const toolArgs =
      typeof request.params?.arguments === 'object' && request.params.arguments !== null
        ? (request.params.arguments as Record<string, unknown>)
        : {}
    const result = invokeTool(toolName, toolArgs)
    if (result === undefined) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown tool "${toolName}".` },
      }
    }
    return { jsonrpc: '2.0', id, result }
  }
  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Unknown method "${request.method}".` },
  }
}

async function callLintDeep(args: Record<string, unknown>) {
  const preflight = await preflightStackSpecForPublishAsync(args.spec)
  if (!preflight.ok && preflight.parseErrors.length > 0) {
    return textResult({ valid: false, parseErrors: preflight.parseErrors }, true)
  }
  return textResult({ valid: preflight.ok, findings: preflight.findings })
}

/** Async MCP JSON-RPC 2.0 handler running the unified M11 deep preflight (including Psychoscript). */
export async function handleMcpRequestAsync(
  request: JsonRpcRequest,
): Promise<JsonRpcResponse | undefined> {
  const asyncTool = request.params?.name
  if (
    request.method === 'tools/call' &&
    (asyncTool === 'stacks_lint' || asyncTool === 'stacks_run_suite')
  ) {
    const id = request.id ?? null
    const toolArgs =
      typeof request.params?.arguments === 'object' && request.params.arguments !== null
        ? (request.params.arguments as Record<string, unknown>)
        : {}
    const result =
      asyncTool === 'stacks_lint' ? await callLintDeep(toolArgs) : await callRunSuite(toolArgs)
    return { jsonrpc: '2.0', id, result }
  }
  return handleMcpRequest(request)
}

function startStdioServer(): void {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (trimmed === '') {
      return
    }
    void (async () => {
      try {
        const req = JSON.parse(trimmed) as JsonRpcRequest
        const res = await handleMcpRequestAsync(req)
        if (res !== undefined) {
          process.stdout.write(`${JSON.stringify(res)}\n`)
        }
      } catch (caught: unknown) {
        const message = caught instanceof Error ? caught.message : String(caught)
        const err: JsonRpcResponse = {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `Parse error: ${message}` },
        }
        process.stdout.write(`${JSON.stringify(err)}\n`)
      }
    })()
  })
}

const isEntrypoint =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]

if (isEntrypoint) {
  startStdioServer()
}
