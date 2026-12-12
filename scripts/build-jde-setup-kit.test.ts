import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'

import { buildJdeSetupKitFiles, writeJdeSetupKitBundle } from './build-jde-setup-kit.ts'

describe('JDE OMW setup kit generator', () => {
  it('generates deterministic OMW manifest, F55STACKS/V55STACKS/GT55STACKS specs, and UDO JSON definitions', () => {
    const files = buildJdeSetupKitFiles({
      version: '1.2.0',
      projectName: 'E1STACKS_BASE',
      productCode: '55',
      environment: 'JDV920',
      includeWarehouse: true,
    })

    expect(files['omw-project.manifest.json']).toBeTruthy()
    expect(files['schema/F55STACKS.table.json']).toBeTruthy()
    expect(files['schema/V55STACKS.view.json']).toBeTruthy()
    expect(files['schema/GT55STACKS.gt.json']).toBeTruthy()
    expect(files['udo/E1STACKS_ORCH_STACKLIST.udo.json']).toBeTruthy()
    expect(files['udo/E1STACKS_ORCH_PUBLISH.udo.json']).toBeTruthy()
    expect(files['udo/ORCH_INVENTORY_TRANSFER.udo.json']).toBeTruthy()
    expect(files['scripts/import-udos.mjs']).toContain('Refusing direct UDO import into non-DV')
    expect(files['CNC_IMPORT_RUNBOOK.md']).toContain('E1STACKS_BASE')

    const manifest = JSON.parse(files['omw-project.manifest.json']!) as {
      projectName: string
      version: string
      objects: { name: string; objectType: string; sha256: string }[]
    }
    expect(manifest.projectName).toBe('E1STACKS_BASE')
    expect(manifest.version).toBe('1.2.0')
    expect(manifest.objects).toHaveLength(14)
    expect(manifest.objects.every((o) => /^[0-9a-f]{64}$/.test(o.sha256))).toBe(true)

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
