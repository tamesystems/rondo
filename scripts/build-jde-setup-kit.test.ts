import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'

import {
  lintOrchestrationDocument,
  parseComponentDocument,
} from '../packages/jde-orchestrator/src/index.ts'
import {
  buildHandheldCycleCountStack,
  buildHandheldItemInquiryStack,
  buildHandheldPoReceivingStack,
} from '../apps/studio/app/stacks/handheld-templates.ts'
import {
  buildIgnitionMaterialIssueStack,
  buildIgnitionScrapReportingStack,
  buildIgnitionWoCompletionStack,
} from '../apps/studio/app/stacks/ignition-templates.ts'
import {
  buildApVoucherExceptionsStack,
  buildCamEquipmentInspectionStack,
  buildCustomerOnboardingStack,
  buildCycleCountApprovalStack,
  buildRfidShipConfirmStack,
} from '../apps/studio/app/stacks/lighthouse-templates.ts'
import {
  buildCheckweigherSpcMonitorStack,
  buildLotQaDispositionStack,
  buildSupplyChainCafeOneStack,
} from '../apps/studio/app/stacks/lighthouse-wave3-templates.ts'
import { buildJdeSetupKitFiles, writeJdeSetupKitBundle } from './build-jde-setup-kit.ts'

describe('JDE OMW setup kit generator', () => {
  it('generates deterministic OMW manifest, F55STACKS/V55STACKS/GT55STACKS specs, and validated Orchestrator Studio UDO JSON definitions', () => {
    const files = buildJdeSetupKitFiles({
      version: '1.2.0',
      projectName: 'E1STACKS_BASE',
      productCode: '55',
      environment: 'JDV920',
      includeWarehouse: true,
      includeLighthouse: true,
      includeIgnition: true,
    })

    expect(files['omw-project.manifest.json']).toBeTruthy()
    expect(files['schema/F55STACKS.table.json']).toBeTruthy()
    expect(files['schema/V55STACKS.view.json']).toBeTruthy()
    expect(files['schema/GT55STACKS.gt.json']).toBeTruthy()
    expect(files['udo/E1STACKS_ORCH_STACKLIST.udo.json']).toBeTruthy()
    expect(files['udo/E1STACKS_ORCH_PUBLISH.udo.json']).toBeTruthy()
    expect(files['udo/ORCH_INVENTORY_TRANSFER.udo.json']).toBeTruthy()
    expect(files['udo/ORCH_GET_CYCLE_COUNT_LINES.udo.json']).toBeTruthy()
    expect(files['udo/ORCH_SUBMIT_CYCLE_COUNT.udo.json']).toBeTruthy()
    expect(files['scripts/import-udos.mjs']).toContain('Refusing direct UDO import into non-DV')
    expect(files['CNC_IMPORT_RUNBOOK.md']).toContain('E1STACKS_BASE')

    const manifest = JSON.parse(files['omw-project.manifest.json']!) as {
      projectName: string
      version: string
      objects: { name: string; objectType: string; path: string; sha256: string }[]
    }
    expect(manifest.projectName).toBe('E1STACKS_BASE')
    expect(manifest.version).toBe('1.2.0')
    expect(manifest.objects.every((o) => /^[0-9a-f]{64}$/.test(o.sha256))).toBe(true)

    // Every UDO JSON validates cleanly against @tamesystems/jde-orchestrator codecs with zero lint errors.
    const udoObjects = manifest.objects.filter((o) => o.objectType === 'UDO_ORCH')
    expect(udoObjects.length).toBeGreaterThanOrEqual(45)
    for (const udo of udoObjects) {
      const raw = JSON.parse(files[udo.path]!) as Record<string, unknown>
      const parsed = parseComponentDocument('orchestration', raw, udo.name)
      expect(parsed.kind).toBe('orchestration')
      if (parsed.kind === 'orchestration') {
        expect(parsed.document.name).toBe(udo.name)
        expect(parsed.document.steps.length).toBeGreaterThan(0)
        const errors = lintOrchestrationDocument(parsed.document).filter(
          (f) => f.severity === 'error',
        )
        expect(errors, `lint errors in ${udo.name}: ${JSON.stringify(errors)}`).toEqual([])
      }
    }

    // Every ORCH_* referenced by Handheld, Lighthouse WF 1-8, and Ignition templates exists in the setup kit.
    const shippedSpecs = [
      buildHandheldPoReceivingStack(new Set()),
      buildHandheldCycleCountStack(new Set()),
      buildHandheldItemInquiryStack(new Set()),
      buildIgnitionWoCompletionStack(new Set()),
      buildIgnitionScrapReportingStack(new Set()),
      buildIgnitionMaterialIssueStack(new Set()),
      buildCycleCountApprovalStack(new Set()),
      buildCustomerOnboardingStack(new Set()),
      buildCamEquipmentInspectionStack(new Set()),
      buildApVoucherExceptionsStack(new Set()),
      buildRfidShipConfirmStack(new Set()),
      buildCheckweigherSpcMonitorStack(new Set()),
      buildSupplyChainCafeOneStack(new Set()),
      buildLotQaDispositionStack(new Set()),
    ]
    const kitNames = new Set(udoObjects.map((u) => u.name))
    const missing: string[] = []
    for (const spec of shippedSpecs) {
      for (const binding of Object.values(spec.orchestrations)) {
        if (binding.name.startsWith('ORCH_') && !kitNames.has(binding.name)) {
          missing.push(`${spec.meta.id}:${binding.name}`)
        }
      }
    }
    expect(missing).toEqual([])

    const catalogOnly = buildJdeSetupKitFiles({ version: '1.2.0', includeWarehouse: false })
    const catManifest = JSON.parse(catalogOnly['omw-project.manifest.json']!) as {
      objects: unknown[]
    }
    expect(catManifest.objects).toHaveLength(8)
  })

  it('writes exploded kit directory and deterministic zip archive', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'rondo-kit-'))
    try {
      const result = writeJdeSetupKitBundle({
        version: '2.0.0',
        outputDir: tempDir,
      })
      expect(existsSync(result.outputZipPath)).toBe(true)
      expect(existsSync(result.manifestPath)).toBe(true)
      expect(result.fileCount).toBeGreaterThanOrEqual(16)
      expect(result.byteLength).toBeGreaterThan(1000)

      const zipBytes = readFileSync(result.outputZipPath)
      // Standard PKZIP header signature PK\x03\x04
      expect(zipBytes[0]).toBe(0x50)
      expect(zipBytes[1]).toBe(0x4b)
      expect(zipBytes[2]).toBe(0x03)
      expect(zipBytes[3]).toBe(0x04)
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
