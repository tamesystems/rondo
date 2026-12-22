import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

import {
  assertDistFreeOfTestSentinels,
  buildCheckCatalog,
  buildStudioWithDigest,
  distDigestPath,
  executeCheckStep,
  verifyDistDigest,
  writeDistDigest,
} from './check-registry.ts'

// Builds the byte-verified Classic Page artifacts, writes immutable build receipts, verifies
// them, then runs the black-box Playwright journeys against the unchanged dist folders.

const root = resolve('.')
const studioDist = join(root, 'apps', 'studio', 'dist')
const playerDist = join(root, 'apps', 'player', 'dist')
const studioReceipt = distDigestPath(root, 'studio')
const playerReceipt = distDigestPath(root, 'player')
const witnessReport = join(root, '.verifiability-cache', 'e2e-witness-results.json')

function buildPlayerWithDigest(): void {
  const step = buildCheckCatalog(root)['build-player']
  if (step === undefined) {
    throw new Error('Build player check step is missing from the check registry.')
  }
  executeCheckStep(step, root)
  assertDistFreeOfTestSentinels(playerDist)
  const manifest = writeDistDigest(root, playerDist, 'player', playerReceipt)
  process.stdout.write(
    `ok  built apps/player/dist (${manifest.fileCount} files, sha256:${manifest.digest.slice(0, 12)}, src:${manifest.sourceFingerprint.slice(0, 12)})\n`,
  )
}

function verifyArtifacts(): void {
  verifyDistDigest({
    rootDir: root,
    distDir: studioDist,
    page: 'studio',
    receiptPath: studioReceipt,
  })
  verifyDistDigest({
    rootDir: root,
    distDir: playerDist,
    page: 'player',
    receiptPath: playerReceipt,
  })
  process.stdout.write('ok  verified immutable Studio and Classic Player dist build receipts\n')
}

function runPlaywright(): number {
  const cli = join(root, 'node_modules', '@playwright', 'test', 'cli.js')
  mkdirSync(join(root, '.verifiability-cache'), { recursive: true })
  rmSync(witnessReport, { force: true })
  const run = spawnSync(process.execPath, [cli, 'test', '--config', 'e2e/playwright.config.ts'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, NO_COLOR: '1', RONDO_E2E_WITNESS_REPORT: witnessReport },
  })
  if (run.error !== undefined) {
    throw run.error
  }
  return run.status ?? 1
}

buildStudioWithDigest(root, studioReceipt)
buildPlayerWithDigest()
verifyArtifacts()
process.exit(runPlaywright())
