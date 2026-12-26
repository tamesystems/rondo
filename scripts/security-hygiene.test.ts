import { describe, expect, it } from 'vite-plus/test'

import { generateCycloneDxSbom } from './generate-sbom.ts'
import {
  checkWorkflowSupplyChain,
  scanTextForSecrets,
  scanTrackedFilesForSecrets,
} from './security-hygiene.ts'

describe('Wave GC-8.3 R13.A1 CI supply-chain security & SBOM gates', () => {
  it('verifies every GitHub workflow pins 40-char SHAs, sets minimal permissions, and verifies bundletool SHA-256', () => {
    expect(checkWorkflowSupplyChain()).toEqual([])
  })

  it('finds zero leaked private keys or high-signal tokens in tracked files and catches synthetic leaks', () => {
    expect(scanTrackedFilesForSecrets()).toEqual([])
    expect(
      scanTextForSecrets(
        'fake.ts',
        '-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----',
      ),
    ).toHaveLength(1)
    expect(scanTextForSecrets('fake.ts', `const t = "ghp_${'a'.repeat(36)}"`)).toHaveLength(1)
  })

  it('generates a deterministic CycloneDX 1.5 SBOM with lockfile SHA-256 and workspace components', () => {
    const sbom = generateCycloneDxSbom()
    expect(sbom.bomFormat).toBe('CycloneDX')
    expect(sbom.specVersion).toBe('1.5')
    expect(sbom.metadata.lockfileSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(sbom.components.length).toBeGreaterThan(20)
    expect(sbom.components.some((c) => c.name === '@tamesystems/jde-wire')).toBe(true)
  })
})
