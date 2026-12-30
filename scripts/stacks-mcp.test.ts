import { describe, expect, it } from 'vite-plus/test'

import { HELD_ORDERS_STACK } from '../packages/rondo-stacks/src/core.ts'
import { handleMcpRequest, handleMcpRequestAsync } from './stacks-mcp.ts'

describe('stacks-mcp local MCP server', () => {
  it('handles initialize and lists all 9 Stack authoring tools', () => {
    const init = handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' })
    expect(init?.error).toBeUndefined()
    const initResult = init!.result as { serverInfo: { name: string } }
    expect(initResult.serverInfo.name).toBe('e1-stacks-mcp')

    const listed = handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const listResult = listed!.result as { tools: Array<{ name: string }> }
    expect(listResult.tools.map((t) => t.name)).toEqual([
      'stacks_catalog_prompt',
      'stacks_create_starter',
      'stacks_lint',
      'stacks_apply_patches',
      'stacks_explain_spec',
      'stacks_infer_reply',
      'stacks_export_approval_workflow',
      'stacks_generate_suite',
      'stacks_run_suite',
    ])
  })

  it('creates a starter, applies patches, lints, and explains a StackSpec', () => {
    const created = handleMcpRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'stacks_create_starter',
        arguments: {
          orchestrationName: 'ORCH_ITEM_LOOKUP',
          title: 'Item Lookup',
          mode: 'query',
          inputs: ['Branch_Plant'],
        },
      },
    })
    const createdResult = created!.result as { content: Array<{ text: string }> }
    const createdObj = JSON.parse(createdResult.content[0]!.text) as {
      spec: typeof HELD_ORDERS_STACK
    }
    expect(createdObj.spec.meta.title).toBe('Item Lookup')

    const patched = handleMcpRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'stacks_apply_patches',
        arguments: {
          spec: createdObj.spec,
          patches: [{ op: 'setMeta', printable: true }],
        },
      },
    })
    const patchedResult = patched!.result as { content: Array<{ text: string }> }
    const patchedObj = JSON.parse(patchedResult.content[0]!.text) as {
      ok: boolean
      spec: typeof HELD_ORDERS_STACK
    }
    expect(patchedObj.ok).toBe(true)
    expect(patchedObj.spec.meta.printable).toBe(true)

    const explained = handleMcpRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'stacks_explain_spec',
        arguments: { spec: HELD_ORDERS_STACK },
      },
    })
    const explainedResult = explained!.result as { content: Array<{ text: string }> }
    const summary = explainedResult.content[0]!.text
    expect(summary).toContain('Sales Order Hold Release')
    expect(summary).toContain('Preflight:')
  })

  it('infers rowset paths and JDE-safe column formats via stacks_infer_reply', () => {
    const res = handleMcpRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'stacks_infer_reply',
        arguments: {
          reply: {
            ServiceRequest1: {
              fs_DATABROWSE_F4201: {
                data: {
                  gridData: {
                    rowset: [
                      {
                        F4201_MCU: '00030',
                        F4201_DOCO: '240118',
                        F4201_OTOT: '14850.00',
                        F4201_TRDJ: '2026-12-01',
                      },
                    ],
                  },
                },
              },
            },
          },
        },
      },
    })
    const content = (res!.result as { content: Array<{ text: string }> }).content[0]!.text
    const parsed = JSON.parse(content) as {
      resultPath: string
      suggestedColumns: Array<{ key: string; format?: string }>
    }
    expect(parsed.resultPath).toBe('ServiceRequest1.fs_DATABROWSE_F4201.data.gridData.rowset')
    expect(parsed.suggestedColumns).toEqual([
      { key: 'F4201_MCU', label: 'Branch / Plant' },
      { key: 'F4201_DOCO', label: 'Order Number' },
      { key: 'F4201_OTOT', label: 'Order Total', format: 'currency' },
      { key: 'F4201_TRDJ', label: 'Order Date', format: 'date' },
    ])
  })

  it('generates and runs the baseline StackTestSuite through stacks_generate_suite and stacks_run_suite', async () => {
    const generated = handleMcpRequest({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'stacks_generate_suite', arguments: { spec: HELD_ORDERS_STACK, seed: 11 } },
    })
    const suite = JSON.parse(
      (generated!.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { seed: number; cases: Array<{ id: string }> }
    expect(suite.seed).toBe(11)
    expect(suite.cases.map((c) => c.id)).toEqual([
      'card:search',
      'card:release',
      'mutation:releaseHold:success',
      'mutation:releaseHold:failure',
      'mutation:releaseHold:unknown',
      'mutation:releaseHold:timeout',
    ])

    const ran = await handleMcpRequestAsync({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'stacks_run_suite', arguments: { spec: HELD_ORDERS_STACK, suite } },
    })
    const ranResult = ran!.result as { isError?: boolean; content: Array<{ text: string }> }
    const report = JSON.parse(ranResult.content[0]!.text) as {
      ok: boolean
      seed: number
      coverage: { cardsVisited: string[]; mutationOutcomesMissed: string[] }
      cases: Array<{ id: string; ok: boolean; diagnostics: string[] }>
    }
    expect(report.cases.filter((c) => !c.ok)).toEqual([])
    expect(report.ok).toBe(true)
    expect(ranResult.isError).toBeUndefined()
    expect(report.seed).toBe(11)
    expect(report.coverage.cardsVisited).toEqual(['search', 'release'])
    expect(report.coverage.mutationOutcomesMissed).toEqual([])

    const failing = await handleMcpRequestAsync({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: {
        name: 'stacks_run_suite',
        arguments: {
          spec: HELD_ORDERS_STACK,
          suite: {
            specId: 'held-orders-workbench',
            seed: 1,
            cases: [
              {
                id: 'wrong-card',
                title: 'Expect the release card without navigating',
                fixture: {},
                steps: [],
                expect: { activeCard: 'release', mutations: [] },
              },
            ],
          },
        },
      },
    })
    const failingResult = failing!.result as { isError?: boolean; content: Array<{ text: string }> }
    expect(failingResult.isError).toBe(true)
    expect(JSON.parse(failingResult.content[0]!.text)).toMatchObject({
      ok: false,
      cases: [
        {
          id: 'wrong-card',
          ok: false,
          diagnostics: ['Expected active card "release" but it was "search".'],
        },
      ],
    })

    const malformed = await handleMcpRequestAsync({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'stacks_run_suite',
        arguments: { spec: HELD_ORDERS_STACK, suite: { cases: 'nope' } },
      },
    })
    const malformedResult = malformed!.result as {
      isError?: boolean
      content: Array<{ text: string }>
    }
    expect(malformedResult.isError).toBe(true)
    expect(malformedResult.content[0]!.text).toMatch(/suite\.cases must be an array/)
  })
})
