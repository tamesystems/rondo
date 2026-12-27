import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  buildStage2AdbForceStopPlan,
  evaluateHardwareDurabilityPromotion,
  type HardwareDurabilityStageReceipt,
} from './durability-qualification-gate.ts'
import {
  auditTextForForbiddenOverclaims,
  loadGsnClaims,
  validateGsnClaims,
  verifyGeneratedSupportMatrix,
  type GsnClaimsFile,
} from './generate-support-matrix.ts'
import { buildReleaseEvidenceManifest } from './release.ts'
import {
  admitReleaseByDigest,
  auditUmbrellaSubpathParity,
  buildQualificationStatement,
  parseGuaranteeEvidenceEntries,
  REQUIRED_RELEASE_GUARANTEES,
  signQualificationStatement,
  verifyQualificationStatementSignature,
} from './release-admission.ts'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe('GC-16.1 SLSA / In-Toto pre-tag digest admission & SDK umbrella parity', () => {
  it('parses live guarantee-evidence.json entries and rejects wrong JSON keys or empty lists', () => {
    expect(() =>
      parseGuaranteeEvidenceEntries(JSON.stringify({ guarantees: [{ id: 'M1' }] })),
    ).toThrow(/legacy\/wrong key "guarantees"/)
    expect(() => parseGuaranteeEvidenceEntries(JSON.stringify({ entries: [] }))).toThrow(
      /must not be empty/,
    )
    expect(() =>
      parseGuaranteeEvidenceEntries(JSON.stringify({ entries: [{ id: 'M1' }, { id: 'M1' }] })),
    ).toThrow(/Duplicate guarantee id/)

    const tempArtifact = join(makeTempDir('gc16-manifest-'), 'studio.zip')
    writeFileSync(tempArtifact, 'fake-studio-zip-bytes')
    const manifest = buildReleaseEvidenceManifest({
      root: REPO_ROOT,
      version: '1.0.0',
      commit: 'abc1234',
      artifactPaths: [tempArtifact],
    })
    for (const id of REQUIRED_RELEASE_GUARANTEES) {
      expect(manifest.guaranteesCovered).toContain(id)
    }
  })

  it('admits a signed digest-bound candidate and rejects drift, missing artifacts, failed gates, empty guarantees, and bad signatures', () => {
    const root = makeTempDir('gc16-admit-')
    mkdirSync(join(root, 'release'), { recursive: true })
    mkdirSync(join(root, 'docs', 'verifiability'), { recursive: true })

    const zipPath = join(root, 'release', 'e1-pages-1.0.0.zip')
    writeFileSync(zipPath, 'deterministic-candidate-zip-v1')
    const evidencePath = join(root, 'docs', 'verifiability', 'guarantee-evidence.json')
    writeFileSync(
      evidencePath,
      JSON.stringify({
        version: 1,
        entries: REQUIRED_RELEASE_GUARANTEES.map((id) => ({ id, title: `Guarantee ${id}` })),
      }),
    )

    const statement = buildQualificationStatement({
      root,
      version: '1.0.0',
      commit: 'deadbeef',
      artifactPaths: [zipPath],
      gateReceipts: [
        { id: 'verify', status: 'passed', exitCode: 0, inputDigest: 'deadbeef' },
        { id: 'package-api-gate', status: 'passed', exitCode: 0, inputDigest: 'deadbeef' },
      ],
    })

    const keys = generateKeyPairSync('ed25519')
    const privatePem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const signed = signQualificationStatement(statement, privatePem, 'release-key-2026')
    expect(verifyQualificationStatementSignature(signed, publicPem)).toBe(true)

    // Positive control: clean signed candidate passes admission
    const ok = admitReleaseByDigest({
      root,
      statement,
      expectedCommit: 'deadbeef',
      requiredGateIds: ['verify', 'package-api-gate'],
      signedEnvelope: signed,
      publicKeyPem: publicPem,
      requireSignature: true,
    })
    expect(ok.admitted).toBe(true)
    expect(ok.failures).toEqual([])
    expect(ok.admittedDigests['release/e1-pages-1.0.0.zip']).toMatch(/^[a-f0-9]{64}$/)

    // Negative control 1: missing required gate or failed gate
    const failedGate = admitReleaseByDigest({
      root,
      statement: {
        ...statement,
        predicate: {
          ...statement.predicate,
          gateReceipts: [{ id: 'verify', status: 'failed', exitCode: 1 }],
        },
      },
      expectedCommit: 'deadbeef',
      requiredGateIds: ['verify', 'package-api-gate'],
    })
    expect(failedGate.admitted).toBe(false)
    expect(failedGate.failures).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Gate receipt "verify" did not pass/),
        expect.stringMatching(/Missing required gate receipt "package-api-gate"/),
      ]),
    )

    // Negative control 1b: missing/blank inputDigest fails closed when expectedCommit is specified
    const missingDigest = admitReleaseByDigest({
      root,
      statement: {
        ...statement,
        predicate: {
          ...statement.predicate,
          gateReceipts: [
            { id: 'verify', status: 'passed', exitCode: 0 },
            { id: 'package-api-gate', status: 'passed', exitCode: 0, inputDigest: '   ' },
          ],
        },
      },
      expectedCommit: 'deadbeef',
      requiredGateIds: ['verify', 'package-api-gate'],
    })
    expect(missingDigest.admitted).toBe(false)
    expect(missingDigest.failures).toEqual(
      expect.arrayContaining([expect.stringMatching(/missing required inputDigest/i)]),
    )

    // Negative control 2: empty guaranteesCovered
    const emptyGuarantees = admitReleaseByDigest({
      root,
      statement: {
        ...statement,
        predicate: {
          ...statement.predicate,
          guaranteesCovered: [],
        },
      },
      expectedCommit: 'deadbeef',
      requiredGateIds: ['verify'],
    })
    expect(emptyGuarantees.admitted).toBe(false)
    expect(emptyGuarantees.failures.some((f) => f.includes('empty guaranteesCovered'))).toBe(true)

    // Negative control 3: wrong signature key
    const otherKeys = generateKeyPairSync('ed25519')
    const wrongPublicPem = otherKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const badSig = admitReleaseByDigest({
      root,
      statement,
      expectedCommit: 'deadbeef',
      requiredGateIds: ['verify'],
      signedEnvelope: signed,
      publicKeyPem: wrongPublicPem,
      requireSignature: true,
    })
    expect(badSig.admitted).toBe(false)
    expect(badSig.failures.some((f) => f.includes('signature verification failed'))).toBe(true)

    // Negative control 4: rebuild-after-test artifact drift on disk
    writeFileSync(zipPath, 'rebuilt-different-bytes-v1')
    const drifted = admitReleaseByDigest({
      root,
      statement,
      expectedCommit: 'deadbeef',
      requiredGateIds: ['verify'],
    })
    expect(drifted.admitted).toBe(false)
    expect(drifted.failures.some((f) => f.includes('Artifact digest drift'))).toBe(true)
  })

  it('audits all 38 @tamesystems/jde umbrella subpaths for export/publishConfig/provenance parity', () => {
    const audit = auditUmbrellaSubpathParity(REPO_ROOT)
    expect(audit.ok).toBe(true)
    expect(audit.subpathCount).toBe(38)
    expect(audit.failures).toEqual([])
  })
})

describe('GC-16.2 hardware durability Stage 1-4 qualification gate', () => {
  const validSha = 'a'.repeat(64)
  const fullReceipts: readonly HardwareDurabilityStageReceipt[] = [
    {
      stage: 'stage1-ci-pragma',
      executed: true,
      iterations: 1,
      lostCommittedClaims: 0,
      quickCheckFailures: 0,
      deviceModel: 'CI-Linux',
      osVersion: 'Node 24',
      recordedAt: '2026-12-26T00:00:00Z',
      artifactSha256: validSha,
    },
    {
      stage: 'stage2-adb-force-stop',
      executed: true,
      iterations: 100,
      lostCommittedClaims: 0,
      quickCheckFailures: 0,
      deviceModel: 'Android Emulator API 34',
      osVersion: 'Android 14',
      recordedAt: '2026-12-26T00:00:00Z',
      artifactSha256: validSha,
    },
    {
      stage: 'stage3-dm-log-writes',
      executed: true,
      iterations: 12,
      lostCommittedClaims: 0,
      quickCheckFailures: 0,
      deviceModel: 'Linux dm-log-writes',
      osVersion: 'Kernel 6.8',
      recordedAt: '2026-12-26T00:00:00Z',
      artifactSha256: validSha,
    },
    {
      stage: 'stage4-physical-battery-pull',
      executed: true,
      iterations: 250,
      lostCommittedClaims: 0,
      quickCheckFailures: 0,
      deviceModel: 'Zebra TC52',
      osVersion: 'Android 13',
      recordedAt: '2026-12-26T00:00:00Z',
      artifactSha256: validSha,
    },
  ]

  it('refuses strict promotion without all 4 stages passing cleanly and approves when complete', () => {
    const stage1Only = evaluateHardwareDurabilityPromotion([fullReceipts[0]!])
    expect(stage1Only.eligibleForStrict).toBe(false)
    expect(stage1Only.durabilityTier).toBe('best-effort')
    expect(stage1Only.failures).toHaveLength(3)

    const lostClaim = evaluateHardwareDurabilityPromotion([
      ...fullReceipts.slice(0, 3),
      { ...fullReceipts[3]!, lostCommittedClaims: 1 },
    ])
    expect(lostClaim.eligibleForStrict).toBe(false)
    expect(lostClaim.failures.some((f) => f.includes('lost committed claim'))).toBe(true)

    const passed = evaluateHardwareDurabilityPromotion(fullReceipts)
    expect(passed.eligibleForStrict).toBe(true)
    expect(passed.durabilityTier).toBe('strict')
    expect(passed.failures).toEqual([])
  })

  it('builds deterministic Stage 2 adb force-stop crash plans', () => {
    const plan = buildStage2AdbForceStopPlan({
      packageId: 'com.tamesystems.rondo.player',
      activityName: '.MainActivity',
      iterations: 3,
      serial: 'emulator-5554',
    })
    expect(plan).toHaveLength(3)
    expect(plan[0]?.killCmd).toEqual([
      'adb',
      '-s',
      'emulator-5554',
      'shell',
      'am',
      'force-stop',
      'com.tamesystems.rondo.player',
    ])
    expect(plan[2]?.verifyCmd).toContain('PRAGMA quick_check;')
  })
})

describe('GC-16.3 GSN tiered claims.json v2 & generated support matrix', () => {
  it('validates live claims.json, verifies generated SUPPORT_MATRIX.generated.md, and catches forbidden overclaims', () => {
    const claims = loadGsnClaims(REPO_ROOT)
    expect(validateGsnClaims(REPO_ROOT, claims)).toEqual([])
    expect(verifyGeneratedSupportMatrix(REPO_ROOT).ok).toBe(true)

    // Negative control: catches forbidden overclaims in public docs
    const overclaims = auditTextForForbiddenOverclaims(
      'README.md',
      'Rondo is live-verified on Tools 9.2.6 with 37 typed subpaths and certified on Ignition 8.1 LTS.',
      claims,
    )
    expect(overclaims).toHaveLength(3)

    // Negative control: rejects missing evidenceRefs & wrong subpath counts
    const brokenClaims: GsnClaimsFile = {
      ...claims,
      claims: [
        {
          id: 'CLM-BROKEN',
          area: 'Broken',
          tier: 'verified-live',
          statement: 'Fake live claim',
          expectedUmbrellaSubpathCount: 37,
          evidenceRefs: ['docs/does-not-exist.md'],
          openDecisions: [],
          forbiddenOverclaims: [],
        },
      ],
    }
    const failures = validateGsnClaims(REPO_ROOT, brokenClaims)
    expect(failures).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/missing evidenceRef/),
        expect.stringMatching(/cites no live fixture/),
        expect.stringMatching(/declares 37 umbrella subpaths/),
      ]),
    )
  })
})
