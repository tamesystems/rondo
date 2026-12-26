// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeAll, describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  createMemoryTagBridge,
  defaultStackRuntimeEnv,
  evaluateExpr,
  evaluatePredicate,
  lintStackSpec,
  normalizeTagQuality,
  parseStackSpec,
  resolveStackTargets,
  StackSession,
  type StackSpec,
} from './core.ts'
import { StackRenderer } from './StackRenderer.tsx'

beforeAll(() => {
  const desc = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
  const originalInsertRule = desc?.value as
    | ((this: CSSStyleSheet, rule: string, index?: number) => number)
    | undefined
  CSSStyleSheet.prototype.insertRule = function patchedInsertRule(
    rule: string,
    index?: number,
  ): number {
    try {
      return originalInsertRule ? originalInsertRule.call(this, rule, index) : 0
    } catch {
      return 0
    }
  }
})

afterEach(() => {
  document.body.innerHTML = ''
})

function buildMesCompletionSpec(): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'mes-wo-completion',
      title: 'Work Order Completion',
      targets: ['ignition'],
    },
    tags: {
      scaleWeight: {
        label: 'Line 1 Net Scale Weight',
        defaultPath: '[default]Line1/Scale/NetWeight',
        mode: 'read',
        dataType: 'number',
        requireGoodQuality: true,
      },
      completeAck: {
        label: 'PLC Completion Ack',
        defaultPath: '[default]Line1/MES/CompleteAck',
        mode: 'write',
        dataType: 'boolean',
      },
    },
    orchestrations: {
      completeWo: {
        name: 'ORCH_P31114_WO_Complete',
        label: 'Complete Work Order',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    initialState: { workOrder: '400125' },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Complete',
        blocks: [
          {
            kind: 'facts',
            id: 'live-plc',
            items: [
              { label: 'Scale Weight', value: { $tag: 'scaleWeight' } },
              { label: 'Scale Quality', value: { $tagQuality: 'scaleWeight' } },
            ],
          },
          {
            kind: 'actions',
            id: 'submit-bar',
            buttons: [
              {
                id: 'btn-complete',
                label: 'Post Completion',
                variant: 'primary',
                disabled: { op: 'not', clause: { op: 'tagGood', tag: 'scaleWeight' } },
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'completeWo',
                    inputs: {
                      workOrder: { $state: 'workOrder' },
                      quantity: { $tag: 'scaleWeight' },
                    },
                    onSuccess: [{ type: 'writeTag', tag: 'completeAck', value: true }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function fakeEnterpriseOne(onInvoke?: () => void): EnterpriseOne {
  const { client } = createFakeOrchestrationClient((name) => {
    onInvoke?.()
    return { jde__status: 'SUCCESS', orchestration: name }
  })
  return {
    client,
    user: { userId: 'OP01', environment: 'JDV920', role: '*ALL' },
  }
}

describe('Ignition Perspective Phase I-1: PLC tag contract, quality gate & linter', () => {
  it('parses ignition target and tags in StackSpec and normalizes OPC-UA quality codes', () => {
    const spec = buildMesCompletionSpec()
    const parsed = parseStackSpec(spec)
    expect(parsed.ok).toBe(true)
    expect(resolveStackTargets(spec)).toEqual(['ignition'])
    expect(normalizeTagQuality('Good')).toBe('good')
    expect(normalizeTagQuality(192)).toBe('good')
    expect(normalizeTagQuality('Good_InitialData')).toBe('uncertain')
    expect(normalizeTagQuality('Good_Provisional')).toBe('uncertain')
    expect(normalizeTagQuality('Good_WritePending')).toBe('uncertain')
    expect(normalizeTagQuality('Good_LocalOverride')).toBe('uncertain')
    expect(normalizeTagQuality(2)).toBe('uncertain')
    expect(normalizeTagQuality(200)).toBe('uncertain')
    expect(normalizeTagQuality(201)).toBe('uncertain')
    expect(normalizeTagQuality(202)).toBe('uncertain')
    expect(normalizeTagQuality('Uncertain_LastUsable')).toBe('uncertain')
    expect(normalizeTagQuality('Bad_Stale')).toBe('bad')
    expect(normalizeTagQuality('Mystery')).toBe('unknown')
  })

  it('evaluates $tag, $tagQuality, tagGood, and never coerces Bad tags into 0 or empty string', () => {
    const spec = buildMesCompletionSpec()
    const baseCtx = {
      state: {},
      user: { userId: 'OP01' },
      tagSpecs: spec.tags,
    }
    const goodCtx = {
      ...baseCtx,
      tags: { scaleWeight: { value: 1245.5, quality: 'good' as const } },
    }
    expect(evaluateExpr({ $tag: 'scaleWeight' }, goodCtx)).toBe(1245.5)
    expect(evaluateExpr({ $tagQuality: 'scaleWeight' }, goodCtx)).toBe('good')
    expect(evaluatePredicate({ op: 'tagGood', tag: 'scaleWeight' }, goodCtx)).toBe(true)
    expect(
      evaluateExpr({ $template: '{{tag.scaleWeight}} lb ({{tagQuality.scaleWeight}})' }, goodCtx),
    ).toBe('1245.5 lb (good)')

    const badCtx = {
      ...baseCtx,
      tags: { scaleWeight: { value: 1245.5, quality: 'bad' as const } },
    }
    expect(evaluateExpr({ $tag: 'scaleWeight' }, badCtx)).toBeNull()
    expect(evaluateExpr({ $tagQuality: 'scaleWeight' }, badCtx)).toBe('bad')
    expect(evaluatePredicate({ op: 'tagGood', tag: 'scaleWeight' }, badCtx)).toBe(false)
  })

  it('blocks JDE mutations when a required OPC-UA tag has Bad quality or Gateway is disconnected', async () => {
    const spec = buildMesCompletionSpec()
    const bridge = createMemoryTagBridge({
      scaleWeight: { value: 980.25, quality: 'bad' },
      completeAck: { value: false, quality: 'good' },
    })
    let calls = 0
    const e1 = fakeEnterpriseOne(() => {
      calls += 1
    })
    const session = new StackSession(() => {}, {
      ...defaultStackRuntimeEnv(undefined, 'live'),
      mutationDurability: 'accept-best-effort',
      tagBridge: bridge,
    })
    session.sync(spec, e1)

    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'completeWo',
        inputs: { workOrder: { $state: 'workOrder' }, quantity: { $tag: 'scaleWeight' } },
        onSuccess: [{ type: 'writeTag', tag: 'completeAck', value: true }],
      },
    ])
    expect(calls).toBe(0)
    expect(session.snapshot.notice?.headline).toContain('PLC tag quality fault')
    expect(bridge.getWriteLog()).toHaveLength(0)

    // Flip tag to Good, but disconnect Gateway → still blocked
    bridge.setTag('scaleWeight', { value: 980.25, quality: 'good' })
    session.setGatewayConnected(false)
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'completeWo',
        inputs: { workOrder: { $state: 'workOrder' }, quantity: { $tag: 'scaleWeight' } },
        onSuccess: [{ type: 'writeTag', tag: 'completeAck', value: true }],
      },
    ])
    expect(calls).toBe(0)
    expect(session.snapshot.notice?.headline).toContain('Gateway connection lost')

    // Reconnect Gateway with Good tag → succeeds and executes onSuccess PLC handshake writeTag
    session.setGatewayConnected(true)
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'completeWo',
        inputs: { workOrder: { $state: 'workOrder' }, quantity: { $tag: 'scaleWeight' } },
        onSuccess: [{ type: 'writeTag', tag: 'completeAck', value: true }],
      },
    ])
    expect(calls).toBe(1)
    expect(bridge.getWriteLog()).toHaveLength(1)
    expect(bridge.getWriteLog()[0]?.tagKey).toBe('completeAck')
    expect(bridge.getWriteLog()[0]?.value).toBe(true)
    session.dispose()
  })

  it('enforces all Ignition preflight lint rules', () => {
    const clean = buildMesCompletionSpec()
    const cleanCodes = lintStackSpec(clean).map((f) => f.code)
    expect(cleanCodes.filter((c) => c.startsWith('IGNITION_'))).toEqual([])

    const broken: StackSpec = {
      ...clean,
      meta: { id: 'broken-ign', title: 'Broken', targets: ['ignition'] },
      cafeOneParams: { wo: 'DOCO' },
      cards: [
        {
          id: 'main',
          title: 'Main',
          onEnter: [{ type: 'writeTag', tag: 'completeAck', value: true }],
          blocks: [
            {
              kind: 'actions',
              id: 'acts',
              buttons: [
                {
                  id: 'b1',
                  label: 'Bad mix',
                  actions: [
                    { type: 'openFastPath', command: 'P4111' },
                    {
                      type: 'callOrchestration',
                      binding: 'completeWo',
                      inputs: { qty: { $tag: 'missingTag' } },
                    },
                    { type: 'writeTag', tag: 'scaleWeight', value: 0 },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }
    const codes = new Set(lintStackSpec(broken).map((f) => f.code))
    expect(codes.has('IGNITION_UNSUPPORTED_E1_ACTION')).toBe(true)
    expect(codes.has('IGNITION_UNKNOWN_TAG')).toBe(true)
    expect(codes.has('IGNITION_READONLY_TAG_WRITE')).toBe(true)
    expect(codes.has('IGNITION_TAG_WRITE_AUTO_TRIGGER')).toBe(true)
    expect(codes.has('IGNITION_TAG_WRITE_BEFORE_CONFIRM')).toBe(true)

    const nonIgnition: StackSpec = {
      ...clean,
      meta: { id: 'e1-only-tags', title: 'E1 Only', targets: ['e1'] },
    }
    expect(
      lintStackSpec(nonIgnition).some((f) => f.code === 'IGNITION_NON_IGNITION_TAG_USAGE'),
    ).toBe(true)
  })

  it('renders StackRenderer in HMI viewport with live OPC-UA tag fault & Gateway-lost banners', () => {
    const spec = buildMesCompletionSpec()
    const bridge = createMemoryTagBridge({
      scaleWeight: { value: 500, quality: 'bad' },
      completeAck: { value: false, quality: 'good' },
    })
    const e1 = fakeEnterpriseOne()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        enterpriseOne={e1}
        viewport="hmi"
        tagBridge={bridge}
        gatewayConnected={false}
      />,
    )
    root.flush()
    expect(container.querySelector('[data-e1-viewport="hmi"]')).not.toBeNull()
    expect(container.textContent).toContain('Gateway connection lost — mutations disabled')
    expect(container.textContent).toContain('PLC tag quality fault')
    root.dispose()
  })
})
