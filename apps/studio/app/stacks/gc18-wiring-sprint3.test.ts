import { createHash } from 'node:crypto'

import { describe, expect, it, vi } from 'vite-plus/test'

import {
  absorbLiveStudioEdits,
  isWirePathEditable,
  openWorkbenchDoc,
  parseOverlayPolicy,
  planThreeWayGitOpsMerge,
  pushWorkbenchPatches,
} from '@tamesystems/rondo-orchestrator/core'
import {
  createExactDecimalFieldCodec,
  evaluateExpr,
  evaluatePredicate,
  generateSetupKitContractManifest,
} from '@tamesystems/rondo-stacks'

import {
  createIgnitionRuntimeEnv,
  createPerspectiveTagBridge,
} from '../../../../packages/rondo-ignition-web/src/runtime-env.ts'
import { downloadSessionUbePdf } from '../../../../packages/rondo-stacks/src/session-ube.ts'
import { buildJdeSetupKitFiles } from '../../../../scripts/build-jde-setup-kit.ts'
import { CORE_JDE_WORKFLOW_TEMPLATES } from './core-jde-workflows.ts'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { isCopilotProviderAllowed } from './studio/AiCopilotDrawer.tsx'
import { STACK_TEMPLATES } from './templates.ts'

describe('Wiring Sprint 3: Contracts, Core Templates, Exact Codecs, GitOps & Surfaces', () => {
  it('VER-13: dev-mock.ts strictly validates JDE Contract Registry inputs (rejecting invented keys) and build-jde-setup-kit emits contracts/jde-contract-manifest.json', async () => {
    const e1 = createOfflineEnterpriseOne('DEV_BA')

    // Invented/unknown key MUST be rejected with ERROR (zero silent reshaping!)
    const badReply = (await e1.client.invoke('ORCH_P4312_RECEIVE_PO_LINES', {
      OrderNumber: '45001',
      OrderType: 'OP',
      BranchPlant: '00030',
      LineNumber: '1.000',
      QuantityReceived: '5',
      Location: 'RCV-01',
      InventedFakeKey: 'should-fail',
    })) as Record<string, unknown>
    expect(badReply['status']).toBe('ERROR')
    expect(String(badReply['message'])).toContain('InventedFakeKey')

    // Valid contract payload succeeds with required confirmationEvidence keys
    const goodReply = (await e1.client.invoke('ORCH_P4312_RECEIVE_PO_LINES', {
      OrderNumber: '45001',
      OrderType: 'OP',
      BranchPlant: '00030',
      LineNumber: '1.000',
      QuantityReceived: '5',
      Location: 'RCV-01',
    })) as Record<string, unknown>
    expect(goodReply['jde__status']).toBe('SUCCESS')
    expect(goodReply['rowsUpdated']).toBe(1)
    expect(typeof goodReply['receiptDocumentNumber']).toBe('string')

    // All 6 everyday Core JDE Workflows are registered in STACK_TEMPLATES
    const templateIds = new Set(STACK_TEMPLATES.map((t) => t.id))
    for (const coreTpl of CORE_JDE_WORKFLOW_TEMPLATES) {
      expect(templateIds.has(coreTpl.meta.id)).toBe(true)
    }

    // Setup kit emits contracts/jde-contract-manifest.json from the single-source registry
    const kitFiles = buildJdeSetupKitFiles({ version: '1.2.3' })
    expect(kitFiles['contracts/jde-contract-manifest.json']).toBeDefined()
    const contractManifest = JSON.parse(kitFiles['contracts/jde-contract-manifest.json']!) as {
      readonly contracts: readonly unknown[]
    }
    expect(contractManifest.contracts).toEqual(generateSetupKitContractManifest())
    const omwManifest = JSON.parse(kitFiles['omw-project.manifest.json']!) as {
      readonly contractManifestPath?: string
      readonly contractManifestSha256?: string
    }
    expect(omwManifest.contractManifestPath).toBe('contracts/jde-contract-manifest.json')
    expect(omwManifest.contractManifestSha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('VER-11: eval.ts $math/$sum executes exact BigInt decimal arithmetic and session-ube.ts falls back to SHA-256-verified chunked PDF assembly via invokeQuery on Classic Page JSON proxy errors', async () => {
    const evalCtx = {
      state: {
        a: '0.1',
        b: '0.2',
        price: '19.99',
        qty: 3,
        lines: [{ amt: '$0.10' }, { amt: '$0.20' }, { amt: '$1,000.30' }],
      },
      user: { userId: 'OP1', environment: 'JDV920' },
      now: new Date(1000),
    }
    expect(
      evaluateExpr(
        { $math: { op: 'add', left: { $state: 'a' }, right: { $state: 'b' } } },
        evalCtx,
      ),
    ).toBe(0.3)
    expect(
      evaluateExpr(
        { $math: { op: 'mul', left: { $state: 'price' }, right: { $state: 'qty' } } },
        evalCtx,
      ),
    ).toBe(59.97)
    expect(evaluateExpr({ $sum: { from: 'lines', field: 'amt' } }, evalCtx)).toBe(1000.6)

    const pdfBytes = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n')
    const pdfB64 = Buffer.from(pdfBytes).toString('base64')
    const expectedSha = createHash('sha256').update(pdfBytes).digest('hex')
    const half = Math.ceil(pdfB64.length / 2)

    const invoke = vi.fn(async () => ({
      fileName: 'R42565_9901.pdf',
      sha256Hex: expectedSha,
      chunks: [
        { index: 0, totalChunks: 2, base64Data: pdfB64.slice(0, half) },
        { index: 1, totalChunks: 2, base64Data: pdfB64.slice(half) },
      ],
    }))
    const fakeHost = {
      isDisposed: () => false,
      getEnterpriseOne: () => ({
        user: { userId: 'OP1', environment: 'JDV920' },
        client: {
          invoke,
          callAISService: async () => {
            throw new Error('AISProxy only support JSON responses')
          },
        },
      }),
    }

    const res = await downloadSessionUbePdf(
      fakeHost as unknown as Parameters<typeof downloadSessionUbePdf>[0],
      {
        jobNumber: '9901',
        executionServer: 'ENTSRV01',
        reportName: 'R42565',
        chunkedPdfOrchestration: 'ORCH_UBE_PDF_CHUNKS',
      },
    )
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.fileName).toBe('R42565_9901.pdf')
      expect(res.dataUri.startsWith('data:application/pdf;base64,')).toBe(true)
    }
    expect(invoke).toHaveBeenCalledWith(
      'ORCH_UBE_PDF_CHUNKS',
      expect.objectContaining({ jobNumber: '9901', executionServer: 'ENTSRV01' }),
    )
  })

  it('VER-10: absorbLiveStudioEdits preserves non-conflicting Git edits and graph-ir isWirePathEditable enforces Tools-versioned evidence fail-closed', () => {
    const base = { name: 'ORCH_PO', description: 'Base', jobQueue: 'QBATCH' }
    const desired = { name: 'ORCH_PO', description: 'Git Desc', jobQueue: 'QFAST' }
    const live = { name: 'ORCH_PO', description: 'Live Desc', jobQueue: 'QBATCH' }
    const plan = planThreeWayGitOpsMerge({ base, desired, live })
    expect(plan.status).toBe('conflict')
    const absorbed = absorbLiveStudioEdits(plan, live)
    expect(absorbed.nextDesired['description']).toBe('Live Desc')
    expect(absorbed.nextDesired['jobQueue']).toBe('QFAST')

    expect(isWirePathEditable('orchestration', 'variableTypes', '9.2.26.2').editable).toBe(true)
    expect(isWirePathEditable('orchestration', 'variableTypes', 'unknown').editable).toBe(false)
    expect(isWirePathEditable('orchestration', 'variableTypes', '9.2.7.2').editable).toBe(false)
    expect(isWirePathEditable('workflow', 'workflowTasks', '9.2.26.2').editable).toBe(false)
  })

  it('VER-12: Ignition runtimeEnv exposes stationFence coordinator and PerspectiveTagBridge.verifySnapshot rejects forged tags and static heartbeats', () => {
    const bridge = createPerspectiveTagBridge()
    bridge.syncInputs({ scaleWeight: { value: 999, quality: 'good' } })

    const forged = bridge.verifySnapshot({
      previousHeartbeat: { counter: 10, observedAtMs: 1000 },
      currentHeartbeat: { counter: 11, observedAtMs: 2000 },
      maxHeartbeatAgeMs: 5000,
      nowMs: 2500,
      serverTags: { scaleWeight: { value: 120, quality: 'good' } },
    })
    expect(forged.ok).toBe(false)
    if (!forged.ok) {
      expect(forged.code).toBe('FORGED_TAG_INPUT')
    }

    const staticHb = bridge.verifySnapshot({
      previousHeartbeat: { counter: 1, observedAtMs: 1000 },
      currentHeartbeat: { counter: 1, observedAtMs: 2000 },
      maxHeartbeatAgeMs: 5000,
      nowMs: 2500,
      serverTags: { scaleWeight: { value: 999, quality: 'good' } },
    })
    expect(staticHb.ok).toBe(false)
    if (!staticHb.ok) {
      expect(staticHb.code).toBe('STATIC_HEARTBEAT')
    }

    const env = createIgnitionRuntimeEnv({
      stationKey: 'LINE-01',
      tagBridge: bridge,
      fetch: async () => new Response('{}', { status: 200 }),
    })
    expect(env.stationFence).toBeDefined()
    const lease1 = env.stationFence!.acquire('sess-1', 1000)
    env.stationFence!.forceUnlock({ actorId: 'SHIFT_SUP', reason: 'handoff', nowMs: 2000 })
    const lease2 = env.stationFence!.acquire('sess-2', 2001)
    expect(lease2.generation).toBeGreaterThan(lease1.generation)
    expect(env.stationFence.assertFenceToken(lease1).ok).toBe(false)
    expect(env.stationFence.assertFenceToken(lease2).ok).toBe(true)
  })

  it('Sprint 3.5 REVER3 fixes: keyed-array absorb integrity, fail-closed policies, field-type contract checks, query rows, exact comparisons, Euro codec round-trip, and live toolsVersion gating', async () => {
    // 1. REVER3-02: keyed-array conflict absorb must NOT inject bogus "steps[id=a]" top-level keys
    const arrBase = {
      steps: [
        { id: 'a', label: 'Base A' },
        { id: 'b', label: 'Base B' },
      ],
    }
    const arrDesired = {
      steps: [
        { id: 'a', label: 'Git A' },
        { id: 'b', label: 'Git B' },
      ],
    }
    const arrLive = {
      steps: [
        { id: 'a', label: 'Live A' },
        { id: 'b', label: 'Base B' },
      ],
    }
    const arrPlan = planThreeWayGitOpsMerge({
      base: arrBase,
      desired: arrDesired,
      live: arrLive,
    })
    expect(arrPlan.status).toBe('conflict')
    const arrAbsorbed = absorbLiveStudioEdits(arrPlan, arrLive)
    expect(Object.keys(arrAbsorbed.nextDesired)).toEqual(['steps'])
    expect(arrAbsorbed.nextDesired['steps']).toEqual([
      { id: 'a', label: 'Live A' },
      { id: 'b', label: 'Git B' },
    ])

    // 2. REVER3-01: parseOverlayPolicy fails closed on malformed version/rules/empty selector
    expect(() => parseOverlayPolicy({ version: 2, name: 'x', rules: [] })).toThrow(/version/)
    expect(() => parseOverlayPolicy({ version: 1, name: 'x', rules: 'abc' })).toThrow(/array/)
    expect(() =>
      parseOverlayPolicy({ version: 1, name: 'x', rules: [{ id: 'r1', reason: 'any' }] }),
    ).toThrow(/selector/)

    // 3. REVER3-04: Copilot empty allowlist [] denies all fail-closed
    expect(isCopilotProviderAllowed('openai-compatible', [])).toBe(false)
    expect(isCopilotProviderAllowed('openai-compatible', undefined)).toBe(true)

    // 4. REVER3-04: dev-mock rejects field-type mismatches & returns realistic rows for query contracts
    const e1 = createOfflineEnterpriseOne('DEV_BA')
    const badType = (await e1.client.invoke('ORCH_P4312_RECEIVE_PO_LINES', {
      OrderNumber: '45001',
      OrderType: 'OP',
      BranchPlant: '00030',
      LineNumber: '1.000',
      QuantityReceived: { evil: true },
      Location: 'RCV-01',
    })) as Record<string, unknown>
    expect(badType['status']).toBe('ERROR')
    expect(String(badType['message'])).toContain('exact decimal')

    const poLines = (await e1.client.invoke('ORCH_F4311_OPEN_PO_LINES', {
      BranchPlant: '00030',
    })) as { readonly rows?: readonly unknown[] }
    expect(Array.isArray(poLines.rows) && poLines.rows.length > 0).toBe(true)

    const pendingApprovals = (await e1.client.invoke('ORCH_F4209_PENDING_APPROVALS', {
      BranchPlant: '00030',
    })) as { readonly rows?: readonly unknown[] }
    expect(Array.isArray(pendingApprovals.rows) && pendingApprovals.rows.length > 0).toBe(true)

    // 5. REVER3-03: exact BigInt comparisons & Euro currency codec round-trip & real JAS error match
    expect(
      evaluatePredicate(
        { op: 'gt', left: '9999999999999999.01', right: '9999999999999999.00' },
        { state: {}, user: { userId: 'U', environment: 'JDV920' }, now: new Date(0) },
      ),
    ).toBe(true)
    const eurCodec = createExactDecimalFieldCodec({ kind: 'currency', currencySymbol: '€' })
    const decodedEur = eurCodec.decode('€1,234.50')
    expect(decodedEur.kind).toBe('valid')
    expect(eurCodec.formatDisplay(decodedEur)).toBe('€1,234.50')
    expect(eurCodec.decode('$1,234.50').kind).toBe('invalid')
    expect(eurCodec.decode('1€234.50').kind).toBe('invalid')

    const pdfBytes = new TextEncoder().encode('%PDF-1.4\n%%EOF\n')
    const pdfB64 = Buffer.from(pdfBytes).toString('base64')
    const expectedSha = createHash('sha256').update(pdfBytes).digest('hex')
    const jasFallback = await downloadSessionUbePdf(
      {
        isDisposed: () => false,
        getEnterpriseOne: () => ({
          user: { userId: 'OP1', environment: 'JDV920' },
          client: {
            invoke: async () => ({
              fileName: 'R09801_1.pdf',
              sha256Hex: expectedSha,
              chunks: [{ index: 0, totalChunks: 1, base64Data: pdfB64 }],
            }),
            callAISService: async () => {
              throw new Error('Page services only support JSON requests and replies.')
            },
          },
        }),
      } as unknown as Parameters<typeof downloadSessionUbePdf>[0],
      {
        jobNumber: '1',
        executionServer: 'ENTSRV01',
        reportName: 'R09801',
        chunkedPdfOrchestration: 'ORCH_UBE_PDF_CHUNKS',
      },
    )
    expect(jasFallback.ok).toBe(true)

    // 6. REVER3-02: openWorkbenchDoc with live toolsVersion refuses uncaptured family edits fail-closed
    const liveConnDoc = openWorkbenchDoc({
      family: 'connection',
      single: {
        udoType: 'CONN',
        omwObjectName: 'CONN_DEMO',
        name: 'CONN_DEMO',
        description: 'Demo',
        productCode: '55',
        lifecycle: 'personal',
        metaData: { endpoint: 'https://example.test' },
        rawEnvelope: {},
      },
      toolsVersion: '9.2.26.2',
    })
    expect(() =>
      pushWorkbenchPatches(liveConnDoc, [
        { op: 'set', path: ['endpoint'], value: 'https://changed.test' },
      ]),
    ).toThrow(/Refused non-editable connection wire patch/)
  })
})
