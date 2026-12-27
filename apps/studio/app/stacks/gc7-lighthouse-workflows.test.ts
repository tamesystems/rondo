import { describe, expect, it, vi } from 'vite-plus/test'

import {
  hasLintErrors,
  lintStackSpec,
  parseStackSpec,
  StackSession,
} from '@tamesystems/rondo-stacks/core'
import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'

import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { buildHandheldCycleCountStack } from './handheld-templates.ts'
import {
  buildApVoucherExceptionsStack,
  buildCamEquipmentInspectionStack,
  buildCustomerOnboardingStack,
  buildCycleCountApprovalStack,
  buildRfidShipConfirmStack,
} from './lighthouse-templates.ts'
import {
  buildCheckweigherSpcMonitorStack,
  buildLotQaDispositionStack,
  buildSupplyChainCafeOneStack,
} from './lighthouse-wave3-templates.ts'
import { STACK_TEMPLATES } from './templates.ts'

describe('Wave GC-7.1 Lighthouse BA Workflows 1–8 interactive regression suite', () => {
  it('all 8 Lighthouse workflows parse cleanly with zero lint errors and explicit strict-mock fixtures', async () => {
    const specs = [
      buildCycleCountApprovalStack(new Set()),
      buildHandheldCycleCountStack(new Set()),
      buildCustomerOnboardingStack(new Set()),
      buildCamEquipmentInspectionStack(new Set()),
      buildApVoucherExceptionsStack(new Set()),
      buildRfidShipConfirmStack(new Set()),
      buildCheckweigherSpcMonitorStack(new Set()),
      buildSupplyChainCafeOneStack(new Set()),
      buildLotQaDispositionStack(new Set()),
    ]
    for (const spec of specs) {
      const parsed = parseStackSpec(spec)
      expect(parsed.ok, `${spec.meta.id}: ${parsed.ok ? '' : parsed.errors.join('; ')}`).toBe(true)
      expect(hasLintErrors(lintStackSpec(spec)), `lint errors in ${spec.meta.id}`).toBe(false)
    }

    const strictE1 = createOfflineEnterpriseOne('BA_TEST', { strictUnknownOrchestrations: true })
    const unknownReply = (await strictE1.client.invoke('ORCH_DOES_NOT_EXIST', {})) as {
      status?: string
    }
    expect(unknownReply.status).toBe('ERROR')
  })

  it('WF 5: validates rfidBatch arrays properly so populated EPCs allow shipment confirmation', () => {
    const rfidSpec = buildRfidShipConfirmStack(new Set())
    const form = rfidSpec.cards[0]?.blocks.find((b) => b.kind === 'form')
    expect(form?.kind).toBe('form')
    const scanField = form?.kind === 'form' ? form.fields.find((f) => f.kind === 'scan') : undefined
    expect(scanField?.gs1Map).toEqual({
      '01': 'scannedGtin',
      '10': 'scannedLot',
      '37': 'scannedQty',
    })
    const confirmBtn = form?.kind === 'form' ? form.actions[0] : undefined
    expect(confirmBtn).toBeDefined()

    const e1 = createOfflineEnterpriseOne('DOCK_OP', { strictUnknownOrchestrations: true })
    const env = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
    const session = new StackSession(() => {}, env)
    session.sync(rfidSpec, e1)
    session.setState('shipmentNumber', 'SHP-9001')
    session.setState('carrierRoute', 'MIDWEST-EXP-02')

    // Empty rfidBatch is blocked by form validation.
    session.runFormActions(form!.fields, confirmBtn!.actions, form!.validations)
    expect(session.snapshot.fieldErrors['capturedEpcs']).toContain('Sweep at least one')

    // Populated rfidBatch passes validation and opens confirmation modal.
    session.setState('capturedEpcs', ['303400001111222233334444'])
    session.runFormActions(form!.fields, confirmBtn!.actions, form!.validations)
    expect(session.snapshot.fieldErrors['capturedEpcs']).toBeUndefined()
    expect(session.snapshot.pendingConfirm).toBeDefined()
    session.dispose()
  })

  it('WF 4: bulk AP voucher approval enforces approval tiers & roles fail-closed before dispatching', () => {
    const apSpec = buildApVoucherExceptionsStack(new Set())
    const decisionBar = apSpec.cards[0]!.blocks.find((b) => b.kind === 'decisionBar')!
    expect(decisionBar.kind === 'decisionBar' && decisionBar.submittedAtExpr).toBeDefined()
    const split = apSpec.cards[0]!.blocks.find((b) => b.kind === 'split')!
    const table = split.kind === 'split' ? split.left.find((b) => b.kind === 'table')! : undefined!
    const bulk = table.kind === 'table' ? table.bulkAction! : undefined!
    expect(bulk.approvalPolicyId).toBe('voucherApproval')

    let invoked = 0
    const e1 = createOfflineEnterpriseOne('AP_ANALYST_USER', { strictUnknownOrchestrations: true })
    const wrappedE1 = {
      ...e1,
      client: {
        ...e1.client,
        invoke: async (name: string, payload: Record<string, unknown>) => {
          invoked += 1
          return e1.client.invoke(name, payload)
        },
      },
    }
    const env = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
    const session = new StackSession(() => {}, env)
    session.sync(apSpec, wrappedE1, undefined, ['AP_ANALYST'])
    session.runBulkAction(bulk, [{ F0411_DOC: '550177', F0411_AG: 8150, VARIANCE_AMOUNT: 815 }])
    expect(invoked).toBe(0)
    expect(session.snapshot.pendingConfirm).toBeUndefined()
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.headline).toContain('blocked by approval policy')

    session.sync(apSpec, wrappedE1, undefined, ['AP_MANAGER'])
    session.runBulkAction(bulk, [
      { F0411_DOC: '550177', F0411_AG: 8150, VARIANCE_AMOUNT: 815, F0411_TORG: 'AP_CLERK_REQ' },
    ])
    expect(session.snapshot.pendingConfirm).toBeDefined()
    session.dispose()
  })

  it('WF 2: transaction step reconcileBinding runs live F0101 duplicate check on unconfirmed onboarding step', async () => {
    const onboardSpec = buildCustomerOnboardingStack(new Set())
    const baseE1 = createOfflineEnterpriseOne('AR_CLERK', { strictUnknownOrchestrations: true })
    const unconfirmedE1 = {
      ...baseE1,
      client: {
        ...baseE1.client,
        invoke: async (name: string, payload: Record<string, unknown>) => {
          if (name === 'ORCH_CREATE_CUSTOMER') {
            throw new Error('504 Gateway Timeout')
          }
          return baseE1.client.invoke(name, payload)
        },
      },
    }
    const env = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
    const session = new StackSession(() => {}, env)
    session.sync(onboardSpec, unconfirmedE1)
    session.setState('alphaName', 'Apex Industrial Supply')
    session.setState('taxId', '31-1449201')
    await session.runTransaction('onboardCustomer')
    expect(session.snapshot.pendingConfirm).toBeDefined()
    session.snapshot.pendingConfirm?.onConfirm()
    await vi.waitFor(() => {
      expect(
        session.snapshot.journalRuns.find((r) => r.status === 'paused_unconfirmed'),
      ).toBeDefined()
    })
    const paused = session.snapshot.journalRuns.find((r) => r.status === 'paused_unconfirmed')
    expect(paused).toBeDefined()

    const checked = await session.reconcileJournalStep(paused!.runId)
    expect(checked?.ok).toBe(true)
    expect(checked?.rows.length).toBeGreaterThan(0)
    expect((session.snapshot.state['duplicateMatches'] as unknown[]).length).toBeGreaterThan(0)
    session.dispose()
  })

  it('WF 1–3: cycle count approval tiers, offline floor queue, W-9 & CAM photo staging', () => {
    const ccSpec = buildCycleCountApprovalStack(new Set())
    expect(ccSpec.approvals?.varianceApproval?.tiers.length).toBe(2)

    const hhCcSpec = buildHandheldCycleCountStack(new Set())
    expect(hhCcSpec.orchestrations.submitCount?.offlineQueueable).toBe(true)

    const onboardSpec = buildCustomerOnboardingStack(new Set())
    expect(onboardSpec.orchestrations.uploadW9Document).toBeDefined()

    const camSpec = buildCamEquipmentInspectionStack(new Set())
    expect(camSpec.initialState.meterHours).toBe('')
    expect(camSpec.orchestrations.uploadDefectPhoto).toBeDefined()
  })

  it('WF 6–8: F3711 MCU filter, F4211 RORN join, Lot QA note, and triage refresh', () => {
    const spcSpec = buildCheckweigherSpcMonitorStack(new Set())
    expect(
      spcSpec.orchestrations.loadLineExceptions?.dataService?.queryConditions?.[0]?.valueInput,
    ).toBe('BranchPlant')
    expect(spcSpec.derived?.openExceptionCount).toBeDefined()

    const cafeSpec = buildSupplyChainCafeOneStack(new Set())
    expect(
      cafeSpec.orchestrations.loadImpactedOrders?.dataService?.queryConditions?.[0]?.field,
    ).toBe('RORN')

    const lotSpec = buildLotQaDispositionStack(new Set())
    const drawer = lotSpec.cards.find((c) => c.id === 'lot-custom-disposition')!
    const drawerForm = drawer.blocks.find((b) => b.kind === 'form')!
    expect(
      drawerForm.kind === 'form' && drawerForm.fields.some((f) => f.stateKey === 'qaDecisionNote'),
    ).toBe(true)

    const triage = STACK_TEMPLATES.find((t) => t.id === 'triage-dashboard')!.build(new Set())
    expect(JSON.stringify(triage)).toContain(
      '"onSuccess":[{"type":"callOrchestration","binding":"loadQueue"',
    )
  })
})
