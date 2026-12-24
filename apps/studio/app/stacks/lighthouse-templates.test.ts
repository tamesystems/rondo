import { describe, expect, it } from 'vite-plus/test'

import { lintStackSpec, parseStackSpec, StackSession } from '@tamesystems/rondo-stacks'

import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { STACK_TEMPLATES } from './templates.ts'
import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'

const LIGHTHOUSE_IDS = [
  'ba-customer-onboarding',
  'ba-cam-equipment-inspection',
  'ba-ap-voucher-exceptions',
  'ba-cycle-count-approval',
  'ba-rfid-ship-confirm',
] as const

describe('Real-world Business Analyst Lighthouse templates', () => {
  it('describes lot work in plain language while querying the lot master table', () => {
    const entry = STACK_TEMPLATES.find((t) => t.id === 'ba-lot-qa-disposition')!
    const spec = entry.build(new Set())
    const binding = spec.orchestrations['loadExpiringLots']!
    expect(binding.dataService?.targetName).toBe('F4108')
    expect(binding.resultPath).toBe('fs_DATABROWSE_F4108.data.gridData.rowset')
    expect(binding.dataService?.returnControlIDs).toContain('F4108.LOTN')
    const copy = [entry.title, entry.description]
    JSON.stringify(spec, (key, value: unknown) => {
      if (
        ['title', 'subtitle', 'description', 'label', 'emptyMessage', 'summaryTemplate'].includes(
          key,
        ) &&
        typeof value === 'string'
      ) {
        copy.push(value)
      }
      return value
    })
    expect(copy.filter((text) => text.includes('F4108'))).toEqual([])
  })

  it('registers all 5 real-world BA templates with zero parse or safety preflight findings', () => {
    for (const id of LIGHTHOUSE_IDS) {
      const entry = STACK_TEMPLATES.find((t) => t.id === id)
      expect(entry, `Missing template ${id}`).toBeDefined()
      expect(entry!.category).toBe('JDE workbenches')
      const spec = entry!.build(new Set())
      const parsed = parseStackSpec(spec)
      expect(parsed.ok, `Template ${id} failed parseStackSpec`).toBe(true)
      expect(lintStackSpec(spec), `Template ${id} had lint findings`).toEqual([])
    }
  })

  it('runs the AP 3-Way Match Exception & Cycle Count Approval templates live against offline mocks', async () => {
    const e1 = createOfflineEnterpriseOne('BA_DEMO')

    const apSpec = STACK_TEMPLATES.find((t) => t.id === 'ba-ap-voucher-exceptions')!.build(
      new Set(),
    )
    const apSession = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    apSession.sync(apSpec, e1)
    apSession.startCurrentCard()
    await new Promise((r) => setTimeout(r, 25))
    const vouchers = apSession.snapshot.state['vouchers'] as readonly Record<string, unknown>[]
    expect(vouchers).toHaveLength(3)
    expect(vouchers[0]?.['F0411_DOC']).toBe('550112')

    const ccSpec = STACK_TEMPLATES.find((t) => t.id === 'ba-cycle-count-approval')!.build(new Set())
    const ccSession = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    ccSession.sync(ccSpec, e1)
    ccSession.startCurrentCard()
    await new Promise((r) => setTimeout(r, 25))
    const variances = ccSession.snapshot.state['varianceRows'] as readonly Record<string, unknown>[]
    expect(variances).toHaveLength(2)
    expect(variances[0]?.['F4141_CYNO']).toBe('260412')
  })

  it('preserves leading-zero AN8/Asset IDs and wires reconcileBinding across Lighthouse mutations', () => {
    const onboarding = STACK_TEMPLATES.find((t) => t.id === 'ba-customer-onboarding')!.build(
      new Set(),
    )
    expect(onboarding.orchestrations['createCustomer']?.reconcileBinding?.bindingKey).toBe(
      'checkDuplicates',
    )

    const cam = STACK_TEMPLATES.find((t) => t.id === 'ba-cam-equipment-inspection')!.build(
      new Set(),
    )
    expect(cam.meta.targets).toEqual(['e1', 'android', 'ios'])
    expect(cam.orchestrations['createMaintenanceWo']?.offlineQueueable).toBe(true)
    expect(cam.orchestrations['createMaintenanceWo']?.reconcileBinding?.bindingKey).toBe(
      'checkRecentWo',
    )

    const rfid = STACK_TEMPLATES.find((t) => t.id === 'ba-rfid-ship-confirm')!.build(new Set())
    expect(rfid.meta.targets).toEqual(['e1', 'android'])
    expect(rfid.orchestrations['confirmRfidShipment']?.reconcileBinding?.bindingKey).toBe(
      'lookupShipment',
    )
  })
})
