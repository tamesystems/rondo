import {
  CORE_JDE_ORCHESTRATION_CONTRACTS,
  generateSetupKitContractManifest,
  getJdeOrchestrationContract,
  validateOrchestrationContractPayload,
} from '@tamesystems/rondo-contracts'
import {
  applyLosslessSetPath,
  auditInspectorDescriptorCoverage,
  BEHAVIORAL_INSPECTOR_DESCRIPTORS,
  classifyJdeMutationOutcome,
  compileExecutablePlanAsync,
  validateHermeticEjectPackageJson,
} from '@tamesystems/rondo-stacks/core'
import { describe, expect, it } from 'vite-plus/test'

import { CORE_JDE_WORKFLOW_TEMPLATES } from './core-jde-workflows.ts'

describe('GC-15.1: Single-source JDE Contract Registry & strict payload validation', () => {
  it('GC-15.1: generates setup-kit manifests directly from registry and rejects unknown/invented keys without silent reshaping', () => {
    const manifest = generateSetupKitContractManifest(CORE_JDE_ORCHESTRATION_CONTRACTS)
    expect(manifest.length).toBe(CORE_JDE_ORCHESTRATION_CONTRACTS.length)

    // Exact registered payload passes
    const ok = validateOrchestrationContractPayload('ORCH_P4312_RECEIVE_PO_LINES', {
      OrderNumber: '88041',
      OrderType: 'OP',
      BranchPlant: '00030',
      LineNumber: '1.000',
      QuantityReceived: '10',
      Location: 'RCV-01',
    })
    expect(ok.ok).toBe(true)

    // Invented/drifted key is rejected fail-closed (no silent reshaping!)
    const drifted = validateOrchestrationContractPayload('ORCH_P4312_RECEIVE_PO_LINES', {
      OrderNumber: '88041',
      OrderType: 'OP',
      BranchPlant: '00030',
      LineNumber: '1.000',
      QuantityReceived: '10',
      Location: 'RCV-01',
      InventedMockField: 'oops',
    })
    expect(drifted.ok).toBe(false)
    expect(drifted.errors[0]).toContain('InventedMockField')

    // Missing required field is rejected
    const missing = validateOrchestrationContractPayload('ORCH_P4312_RECEIVE_PO_LINES', {
      OrderNumber: '88041',
    })
    expect(missing.ok).toBe(false)
    expect(missing.errors.some((e) => e.includes('BranchPlant'))).toBe(true)
  })
})

describe('GC-15.2: Schema-driven Inspector descriptors, lossless setPath & hermetic eject validator', () => {
  it('GC-15.2: covers every behavioral StackSpec field in BEHAVIORAL_INSPECTOR_DESCRIPTORS and edits losslessly via setPath', () => {
    expect(auditInspectorDescriptorCoverage(BEHAVIORAL_INSPECTOR_DESCRIPTORS)).toEqual([])

    const spec = {
      version: 1,
      meta: { id: 'demo', title: 'Demo', customNote: 'keep-me' },
      orchestrations: {
        postOrder: { name: 'ORCH_POST', mode: 'mutation', offlineQueueable: false },
      },
    }
    const updated = applyLosslessSetPath(
      spec,
      ['orchestrations', 'postOrder', 'offlineQueueable'],
      true,
    )
    expect(updated.orchestrations.postOrder.offlineQueueable).toBe(true)
    expect(updated.meta.customNote).toBe('keep-me')
    // Original object untouched (immutable)
    expect(spec.orchestrations.postOrder.offlineQueueable).toBe(false)

    // Prototype pollution segments refused fail-closed
    expect(() => applyLosslessSetPath(spec, ['__proto__', 'polluted'], true)).toThrow(/unsafe path/)
  })

  it('GC-15.2: rejects workspace:* and catalog: dependency leaks in standalone ejected package.json', () => {
    const clean = validateHermeticEjectPackageJson({
      name: 'ejected-app',
      dependencies: { '@tamesystems/rondo-stacks': '1.0.0', remix: '3.0.0' },
      devDependencies: { 'vite-plus': '5.1.2' },
    })
    expect(clean.ok).toBe(true)

    const leaked = validateHermeticEjectPackageJson({
      name: 'ejected-app',
      dependencies: { '@tamesystems/rondo-stacks': 'workspace:*', remix: 'catalog:' },
    })
    expect(leaked.ok).toBe(false)
    expect(leaked.leakedSpecifiers).toEqual([
      'dependencies.@tamesystems/rondo-stacks=workspace:*',
      'dependencies.remix=catalog:',
    ])
  })
})

describe('GC-15.3: Everyday Core JDE Operational Workflows (P4312, P4205, P43081, P4114, P0911, WSJ)', () => {
  it('GC-15.3: compiles every core JDE workflow cleanly to CompiledExecutablePlan, matches the Contract Registry, and refuses bare SUCCESS', async () => {
    expect(CORE_JDE_WORKFLOW_TEMPLATES).toHaveLength(6)

    for (const template of CORE_JDE_WORKFLOW_TEMPLATES) {
      const compiled = await compileExecutablePlanAsync(template)
      expect(compiled.ok, `${template.meta.id} must compile cleanly`).toBe(true)

      for (const binding of Object.values(template.orchestrations)) {
        const contract = getJdeOrchestrationContract(binding.name)
        expect(
          contract,
          `${template.meta.id}: ${binding.name} must be in Contract Registry`,
        ).toBeDefined()
        expect(contract?.mode).toBe(binding.mode)

        if (binding.mode === 'mutation') {
          // Bare { jde__status: "SUCCESS" } without required business witness MUST NOT confirm!
          const bareOutcome = classifyJdeMutationOutcome(
            { jde__status: 'SUCCESS' },
            false,
            binding.confirmationEvidence,
          )
          expect(
            bareOutcome.status,
            `${template.meta.id}/${binding.name} must never confirm bare SUCCESS`,
          ).not.toBe('success')
        }
      }
    }
  })
})
