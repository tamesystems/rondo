import { describe, expect, it, vi } from 'vite-plus/test'

import { handleOrchestratorMcpRequest } from './mcp-orchestrator.ts'
import { runOrchCli } from './orch-cli.ts'

async function captureCliJson(argv: readonly string[]): Promise<{
  readonly code: number
  readonly json: Record<string, unknown>
}> {
  let out = ''
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    return true
  })
  try {
    const code = await runOrchCli([...argv, '--json'])
    return { code, json: JSON.parse(out) as Record<string, unknown> }
  } finally {
    spy.mockRestore()
  }
}

async function callMcpTool(name: string, args: Record<string, unknown>) {
  const res = await handleOrchestratorMcpRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  })
  const result = res.result as {
    readonly content: readonly { readonly text: string }[]
    readonly isError?: boolean
  }
  return {
    isError: result.isError === true,
    payload: JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown>,
  }
}

describe('Wave GC-4 CLI & MCP L1/L1.5 Parity', () => {
  it('CLI supports catalog --all, inventory, callers, footprint, impact --checklist, and 3-way compare --chain', async () => {
    const inv = await captureCliJson(['inventory', '--sample'])
    expect(inv.code).toBe(0)
    expect(Number(inv.json['totalUdos'])).toBeGreaterThan(0)

    const cat = await captureCliJson(['catalog', '--all', '--sample'])
    expect(cat.code).toBe(0)
    expect(Array.isArray(cat.json['items'])).toBe(true)

    const callers = await captureCliJson([
      'callers',
      '--id=ORCH_260101001',
      '--type=ORCH',
      '--sample',
    ])
    expect(callers.code).toBe(0)
    expect(Array.isArray(callers.json['callers'])).toBe(true)

    const fp = await captureCliJson(['footprint', '--id=ORCH_260101001', '--type=ORCH', '--sample'])
    expect(fp.code).toBe(0)
    expect((fp.json['footprint'] as unknown[]).length).toBeGreaterThan(0)

    const imp = await captureCliJson([
      'impact',
      '--id=ORCH_260101001',
      '--type=ORCH',
      '--checklist',
      '--sample',
    ])
    expect(imp.code).toBe(0)
    expect(String(imp.json['checklistMarkdown'])).toContain(
      '# Manual Impact Verification Checklist',
    )

    const cmp = await captureCliJson([
      'compare',
      '--id=ORCH_260101001',
      '--type=ORCH',
      '--chain=JPY920,JPD920',
      '--depth=6',
      '--sample',
    ])
    expect(cmp.code).toBe(0)
    const comparison = cmp.json['comparison'] as Record<string, unknown>
    expect(comparison['stages']).toEqual(['SANDBOX', 'JPY920', 'JPD920'])
    expect(String(comparison['markdownReport'])).toContain('# CNC Multi-Environment Chain Report')
  })

  it('MCP supports orch_inventory, orch_callers, orch_footprint, orch_impact, orch_list_catalog(all:true), and multi-family/3-way orch_compare_envs', async () => {
    const inv = await callMcpTool('orch_inventory', { sample: true })
    expect(inv.isError).toBe(false)
    expect(Number(inv.payload['totalUdos'])).toBeGreaterThan(0)

    const allCat = await callMcpTool('orch_list_catalog', { all: true, sample: true })
    expect(allCat.isError).toBe(false)
    expect((allCat.payload['items'] as unknown[]).length).toBeGreaterThan(0)

    const callers = await callMcpTool('orch_callers', {
      omwObjectName: 'ORCH_260101001',
      udoType: 'ORCH',
      sample: true,
    })
    expect(callers.isError).toBe(false)
    expect(Array.isArray(callers.payload['callers'])).toBe(true)

    const fp = await callMcpTool('orch_footprint', {
      omwObjectName: 'ORCH_260101001',
      udoType: 'ORCH',
      sample: true,
    })
    expect(fp.isError).toBe(false)
    expect((fp.payload['footprint'] as unknown[]).length).toBeGreaterThan(0)

    const imp = await callMcpTool('orch_impact', {
      omwObjectName: 'ORCH_260101001',
      udoType: 'ORCH',
      sample: true,
    })
    expect(imp.isError).toBe(false)
    expect(String(imp.payload['manualChecklistMarkdown'])).toContain(
      '# Manual Impact Verification Checklist',
    )

    const cmp = await callMcpTool('orch_compare_envs', {
      rootOmwObjectName: 'SREQ_260101012',
      udoType: 'SREQ',
      chainEnvs: ['JPY920', 'JPD920'],
      maxDepth: 6,
      sample: true,
    })
    expect(cmp.isError).toBe(false)
    expect(cmp.payload['stages']).toEqual(['SANDBOX', 'JPY920', 'JPD920'])
    expect(String(cmp.payload['markdownReport'])).toContain('# CNC Multi-Environment Chain Report')
  })
})
