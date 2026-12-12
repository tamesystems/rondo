import { describe, expect, it } from 'vite-plus/test'

import {
  AisSessionExpiredError,
  OutcomeUnknownError,
  sendAisJsonRequest,
} from '@tamesystems/rondo-host'
import type { StackSpec } from '@tamesystems/rondo-stacks/core'

import {
  analyzeFullStackGraph,
  createOfflineStudioClient,
  parseOrchestrationMetadata,
} from './core.ts'

describe('Rewrite #5: Shared AIS JSON transport & End-to-End Full-Stack Graph', () => {
  it('enforces 444 expiry and 5xx OutcomeUnknownError via shared sendAisJsonRequest', async () => {
    await expect(
      sendAisJsonRequest({
        url: 'https://ais.example.com/test',
        label: 'test call',
        fetch: async () =>
          new Response(JSON.stringify({ errorCode: 'SESSION_EXPIRED' }), { status: 444 }),
      }),
    ).rejects.toBeInstanceOf(AisSessionExpiredError)

    await expect(
      sendAisJsonRequest({
        url: 'https://ais.example.com/test',
        label: 'test call',
        fetch: async () => new Response('Server Error', { status: 503 }),
      }),
    ).rejects.toBeInstanceOf(OutcomeUnknownError)
  })

  it('compiles a unified UI Card -> Orchestration -> JDE Step/Object + PLC Tag graph via @statelyai/graph', async () => {
    const client = createOfflineStudioClient()
    const list = await client.listComponentTree('orchestration')
    const first = list[0]!
    const single = await client.getSingleUdo('ORCH', first.omwObjectName)
    const doc = parseOrchestrationMetadata(single.metaData, {
      omwObjectName: single.omwObjectName,
      name: single.name,
      description: single.description,
    })

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'e2e-graph-stack', title: 'Order Release HMI', targets: ['ignition'] },
      tags: {
        releaseAck: {
          label: 'Release Ack',
          defaultPath: '[default]Line1/ReleaseAck',
          mode: 'write',
          dataType: 'boolean',
        },
      },
      orchestrations: {
        releaseOrder: {
          name: doc.name,
          label: 'Release Held Order',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      initialState: { orderNumber: '400125' },
      initialCard: 'home',
      cards: [
        {
          id: 'home',
          title: 'Release Queue',
          blocks: [
            {
              kind: 'actions',
              id: 'a1',
              buttons: [
                {
                  id: 'b-release',
                  label: 'Release',
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'releaseOrder',
                      inputs: { OrderNumber: { $state: 'orderNumber' } },
                      onSuccess: [
                        { type: 'writeTag', tag: 'releaseAck', value: true },
                        { type: 'navigate', cardId: 'confirm' },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          id: 'confirm',
          title: 'Confirmation',
          blocks: [
            {
              kind: 'actions',
              id: 'a2',
              buttons: [
                {
                  id: 'b-back',
                  label: 'Back',
                  actions: [{ type: 'navigate', cardId: 'home' }],
                },
              ],
            },
          ],
        },
        {
          id: 'orphan',
          title: 'Unreachable Screen',
          blocks: [],
        },
      ],
    }

    const report = analyzeFullStackGraph(spec, [doc])
    expect(report.unreachableCardIds).toEqual(['orphan'])
    expect(report.cardCycles.length).toBeGreaterThan(0)
    expect(report.touchedOrchestrations).toContain(doc.name)
    expect(report.touchedJdeObjects.length).toBeGreaterThan(0)
    expect(report.touchedPlcTags).toEqual(['[default]Line1/ReleaseAck'])
    expect(report.mermaidFlowchart).toContain('flowchart')
    expect(report.mermaidFlowchart).toContain('Release Queue')
  })
})
