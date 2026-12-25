import { describe, expect, it } from 'vite-plus/test'

import { OutcomeUnknownError } from '@tamesystems/rondo-host'
import type { StackSpec } from '@tamesystems/rondo-stacks/core'

import {
  buildOmwPromotionChecklist,
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  createStudioReadClient,
  createStudioWriteClient,
  isAllowedStudioWritePath,
  isWriteAllowedEnvironment,
  parseOrchestrationMetadata,
  previewUdoImportDiff,
  reconcileAmbiguousStudioWrite,
  rehydrateUdoFromGitFiles,
  serializeUdoToGitFiles,
  StudioConflictError,
  traceOrchestrationImpact,
} from './core.ts'

function extractUrl(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input
  }
  return input instanceof URL ? input.href : input.url
}

describe('Orchestrator Studio Phase O-3: guarded writes, conflict/reconciliation, import preview & OMW', () => {
  it('enforces environment DV allowlist and explicit write route allowlist', () => {
    expect(isWriteAllowedEnvironment('JDV920')).toBe(true)
    expect(isWriteAllowedEnvironment('DV920')).toBe(true)
    expect(isWriteAllowedEnvironment('SANDBOX')).toBe(true)
    expect(isWriteAllowedEnvironment('JPY920')).toBe(false)
    expect(isWriteAllowedEnvironment('JPD920')).toBe(false)
    expect(isWriteAllowedEnvironment('JPD920', { allowNonDevEnvironments: true })).toBe(true)

    expect(isAllowedStudioWritePath('/jderest/studio/udo/save/ORCH')).toBe(true)
    expect(isAllowedStudioWritePath('/jderest/studio/udo/reserve/ORCH/ORCH_1')).toBe(true)
    expect(isAllowedStudioWritePath('/jderest/studio/udo/requestpublish/ORCH/ORCH_1')).toBe(true)
    expect(isAllowedStudioWritePath('/jderest/studio/udo/delete/ORCH/ORCH_1')).toBe(false)
    expect(isAllowedStudioWritePath('/jderest/studio/udo/save/ORCH/../delete')).toBe(false)
  })

  it('blocks writes in PD/PY, checks action security, detects fingerprint conflicts, and reconciles ambiguous HTTP 500 writes', async () => {
    let serverMeta: Record<string, unknown> = {
      name: 'ORCH_Demo',
      description: 'Original',
      orchestrationSteps: [],
    }
    let failSaveWith500 = false
    let commitDespite500 = false
    let publishAuthority = true

    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      const url = extractUrl(input)
      if (url.includes('/getActionSecurity/ORCH')) {
        return new Response(
          JSON.stringify({
            udoType: 'ORCH',
            objectTypeEnabled: true,
            createAuthority: true,
            reserveAuthority: true,
            publishAuthority,
          }),
          { status: 200 },
        )
      }
      if (url.includes('/getSingle/ORCH/ORCH_1')) {
        return new Response(
          JSON.stringify({
            omwObjectName: 'ORCH_1',
            name: 'ORCH_Demo',
            group: 'Personal',
            metaData: JSON.stringify(serverMeta),
          }),
          { status: 200 },
        )
      }
      if (url.includes('/udo/save/ORCH')) {
        const rawBody = typeof init?.body === 'string' ? init.body : '{}'
        const body = JSON.parse(rawBody) as { metaData?: string }
        if (failSaveWith500) {
          if (commitDespite500 && body.metaData) {
            serverMeta = JSON.parse(body.metaData) as Record<string, unknown>
          }
          return new Response(JSON.stringify({ message: 'Transient gateway error' }), {
            status: 503,
          })
        }
        if (body.metaData) {
          serverMeta = JSON.parse(body.metaData) as Record<string, unknown>
        }
        return new Response(JSON.stringify({ activeObject: { omwObjectName: 'ORCH_1' } }), {
          status: 200,
        })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    // 1. Non-DV environment (JPD920) is strictly blocked
    const pdSession = {
      endpoint: 'http://localhost:7077',
      token: 'TOK',
      username: 'JDE',
      environment: 'JPD920',
      role: '*ALL',
    }
    const pdRead = createStudioReadClient({
      allowInsecureHttp: true,
      session: pdSession,
      fetch: fakeFetch,
    })
    const pdWrite = createStudioWriteClient({
      allowInsecureHttp: true,
      session: pdSession,
      readClient: pdRead,
      fetch: fakeFetch,
    })
    expect(pdWrite.canWriteInEnvironment).toBe(false)
    const initialDoc = parseOrchestrationMetadata(serverMeta, {
      omwObjectName: 'ORCH_1',
      name: 'ORCH_Demo',
      lifecycle: 'personal',
    })
    await expect(pdWrite.saveUdo('ORCH', initialDoc)).rejects.toThrow(/blocked for environment/i)

    // 2. DV environment enforces action security & optimistic fingerprint conflict check
    const dvSession = { ...pdSession, environment: 'JDV920' }
    const dvRead = createStudioReadClient({
      allowInsecureHttp: true,
      session: dvSession,
      fetch: fakeFetch,
    })
    const dvWrite = createStudioWriteClient({
      allowInsecureHttp: true,
      session: dvSession,
      readClient: dvRead,
      fetch: fakeFetch,
    })

    publishAuthority = false
    await expect(dvWrite.requestPublish('ORCH', initialDoc, 'Please approve')).rejects.toThrow(
      /lacks Request Publication authority/i,
    )
    publishAuthority = true

    // Simulate another user changing serverMeta before save
    serverMeta = { ...serverMeta, description: 'Modified by colleague' }
    await expect(dvWrite.saveUdo('ORCH', initialDoc)).rejects.toBeInstanceOf(StudioConflictError)

    // Reload fresh doc and simulate HTTP 503 ambiguous write where server actually committed
    const freshSingle = await dvRead.getSingleUdo('ORCH', 'ORCH_1')
    const freshDoc = parseOrchestrationMetadata(freshSingle.metaData, {
      omwObjectName: 'ORCH_1',
      name: 'ORCH_Demo',
      productCode: freshSingle.productCode,
      lifecycle: 'personal',
    })
    const editedDoc = { ...freshDoc, description: 'My clean update' }
    failSaveWith500 = true
    commitDespite500 = true
    await expect(dvWrite.saveUdo('ORCH', editedDoc)).rejects.toBeInstanceOf(OutcomeUnknownError)

    const reconciled = await reconcileAmbiguousStudioWrite(dvRead, 'ORCH', 'ORCH_1', editedDoc)
    expect(reconciled.status).toBe('committed')
  })

  it('runs UDO import dry-run diffs blocking reserved overwrites and generates OMW checklists', async () => {
    const readClient = createOfflineStudioClient()
    const writeClient = createOfflineStudioWriteClient('JDV920')
    const s1 = await readClient.getSingleUdo('ORCH', 'ORCH_260101001')
    const existingShared = parseOrchestrationMetadata(s1.metaData, {
      omwObjectName: s1.omwObjectName,
      name: s1.name,
      lifecycle: 'shared',
    })
    const existingReserved = {
      ...existingShared,
      omwObjectName: 'ORCH_RES_1',
      lifecycle: 'reserved' as const,
    }

    const stagedOverwrite = { ...existingShared, description: 'New imported desc' }
    const stagedBlocked = { ...existingReserved, description: 'Attempt overwrite reserved' }
    const stagedCreate = { ...existingShared, omwObjectName: 'ORCH_BRAND_NEW', name: 'ORCH_New' }

    const report = previewUdoImportDiff(
      [stagedOverwrite, stagedBlocked, stagedCreate],
      [existingShared, existingReserved],
    )
    expect(report.createCount).toBe(1)
    expect(report.overwriteCount).toBe(1)
    expect(report.blockedCount).toBe(1)
    expect(report.hasBlockedItems).toBe(true)

    const stack: StackSpec = {
      version: 1,
      meta: { id: 'inv-app', title: 'Inventory App', targets: ['e1', 'android'] },
      initialState: {},
      initialCard: 'home',
      orchestrations: {
        transfer: {
          name: 'ORCH_InventoryTransfer',
          label: 'Transfer',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      cards: [{ id: 'home', title: 'Home', blocks: [] }],
    }
    const deps = await readClient.getDependencies('ORCH', 'ORCH_260101001')
    const usages = traceOrchestrationImpact(stagedOverwrite, [stack])
    const checklist = buildOmwPromotionChecklist({
      draft: stagedOverwrite,
      original: existingShared,
      dependencies: deps,
      usages,
      canvasAttention: [],
      sourceEnvironment: 'JDV920',
      sourceMode: 'live',
      targetEnvironment: 'JPY920',
      omwProject: 'PRJ_41_DEMO',
    })
    expect(checklist.readyForOmwSubmission).toBe(true)
    expect(checklist.markdownSummary).toContain('PRJ_41_DEMO')
    expect(checklist.markdownSummary).toContain('Inventory App')
    expect(checklist.markdownSummary).toContain('EnterpriseOne page · Scanner app')
    expect(checklist.markdownSummary).toContain('- [ ] **UDO View Security (F00950W)** — Confirm')
    const sample = buildOmwPromotionChecklist({
      draft: stagedOverwrite,
      original: existingShared,
      dependencies: deps,
      usages,
      canvasAttention: [],
      sourceEnvironment: 'SANDBOX',
      sourceMode: 'offline',
      targetEnvironment: 'JPY920',
      omwProject: 'PRJ_41_DEMO',
    })
    expect(sample.readyForOmwSubmission).toBe(false)
    expect(sample.approvalChecks.filter((c) => c.status === 'action').map((c) => c.label)).toEqual([
      'Source data',
    ])

    // Offline write client lifecycle smoke
    const reserved = await writeClient.reserveUdo('ORCH', existingShared)
    expect(reserved.lifecycle).toBe('reserved')
    const published = await writeClient.requestPublish('ORCH', existingShared, 'Ready for PY')
    expect(published.lifecycle).toBe('pendingApproval')
    const notes = await writeClient.getNotes('ORCH', existingShared.omwObjectName)
    expect(notes[0]?.text).toContain('Ready for PY')
  })

  it('rehydrates companion .groovy edits into native serviceRequestSteps[0].groovyMethod without root scriptBody contamination', () => {
    const nativeGroovyMeta: Record<string, unknown> = {
      name: 'SREQ_NativeGroovy',
      shortDesc: 'Native 9.2.26.2 Groovy Custom Request',
      serviceRequestSteps: [
        {
          type: 'customServiceRequest',
          scriptLanguage: 'groovy',
          groovyMethod: 'return [status: "OLD"]',
        },
      ],
    }
    const files = serializeUdoToGitFiles('custom_request', {
      omwObjectName: 'SREQ_2612150099',
      name: 'SREQ_NativeGroovy',
      description: 'Native 9.2.26.2 Groovy Custom Request',
      udoType: 'SREQ',
      udoSubtype: 'CUSTOM',
      productCode: '55',
      lifecycle: 'personal',
      metaData: nativeGroovyMeta,
      rawEnvelope: {},
    })
    const udoJson = files.find((f) => f.path.endsWith('.udo.json'))
    const groovyFile = files.find((f) => f.path.endsWith('.groovy'))
    expect(udoJson).toBeDefined()
    expect(groovyFile?.content).toContain('return [status: "OLD"]')

    const rehydrated = rehydrateUdoFromGitFiles(
      udoJson?.content ?? '{}',
      'return [status: "UPDATED"]\r\n',
    )
    expect('scriptBody' in rehydrated.udo.metaData).toBe(false)
    const steps = rehydrated.udo.metaData['serviceRequestSteps'] as readonly Record<
      string,
      unknown
    >[]
    expect(steps[0]?.['groovyMethod']).toBe('return [status: "UPDATED"]')
  })
})
