import { describe, expect, it } from 'vite-plus/test'

import type { DiscoveredOrchestration } from '@tamesystems/rondo-host'

import {
  computeRolloutBucket,
  createFleetTelemetryCollector,
  isDeviceEligibleForRollout,
} from './fleet-telemetry.ts'
import {
  buildGitStackBundle,
  importCanonicalStackJson,
  serializeCanonicalStackJson,
} from './git-sync.ts'
import { hasLintErrors, lintStackSpec } from './lint.ts'
import {
  buildPromotionPlan,
  DEFAULT_ENVIRONMENT_PROFILES,
  loadEnvironmentProfiles,
  saveEnvironmentProfiles,
} from './promotion.ts'
import { applyGeneratedCardToSpec, generateCardFromOrchestration } from './schema-card-generator.ts'
import type { StackSpec } from './spec.ts'
import { generateEd25519SigningKeyPair } from './spec-signing.ts'

const DISCOVERED_TRANSFER: DiscoveredOrchestration = {
  name: 'ORCH_INVENTORY_TRANSFER',
  description: 'Move stock between warehouse locations in P4113.',
  inputFormat: 'inputs',
  inputs: [
    { name: 'LITM', type: 'String', required: true },
    { name: 'LOCN', type: 'String', required: true },
    { name: 'TRQT', type: 'Numeric', required: true },
    { name: 'TRDJ', type: 'Date', required: false },
    { name: 'DCTO', type: 'String', required: false },
  ],
  outputs: [
    { name: 'DocumentNumber', type: 'String' },
    { name: 'TransferQty', type: 'Numeric' },
  ],
}

describe('Phase 15 — Schema card generator, Git sync, DV→PY→PD promotion & fleet telemetry', () => {
  it('deterministically generates a lint-clean handheld card from /discover.ais, Jargon labels, and F0005 UDCs', () => {
    const generated = generateCardFromOrchestration({
      orchestration: DISCOVERED_TRANSFER,
      jargonLabels: { LITM: 'Item Number', LOCN: 'Bin Location', TRQT: 'Transfer Quantity' },
      udcBindings: { DCTO: { sy: '00', rt: 'DT' } },
      target: 'android',
    })

    expect(generated.binding.mode).toBe('mutation')
    expect(generated.binding.confirmMessage).toBeDefined()
    const formBlock = generated.card.blocks[0] as Extract<
      StackSpec['cards'][number]['blocks'][number],
      { kind: 'form' }
    >
    expect(formBlock.kind).toBe('form')
    const byId = new Map(formBlock.fields.map((f) => [f.id, f]))
    expect(byId.get('litm')).toMatchObject({ kind: 'scan', label: 'Item Number' })
    expect(byId.get('locn')).toMatchObject({ kind: 'scan', label: 'Bin Location' })
    expect(byId.get('trqt')).toMatchObject({ kind: 'quantity', label: 'Transfer Quantity' })
    expect(byId.get('trdj')?.kind).toBe('date')
    expect(byId.get('dcto')).toMatchObject({ kind: 'select', udc: { sy: '00', rt: 'DT' } })

    const tableBlock = generated.card.blocks[1] as Extract<
      StackSpec['cards'][number]['blocks'][number],
      { kind: 'table' }
    >
    expect(tableBlock.kind).toBe('table')
    expect(tableBlock.mobileCardTemplate).toMatchObject({
      titleKey: 'DocumentNumber',
      metricKey: 'TransferQty',
    })

    const baseSpec: StackSpec = {
      version: 1,
      meta: { id: 'wh-generated', title: 'Generated Warehouse App', targets: ['android'] },
      initialCard: generated.card.id,
      initialState: {},
      orchestrations: {},
      cards: [],
    }
    const merged = applyGeneratedCardToSpec(baseSpec, generated)
    expect(hasLintErrors(lintStackSpec(merged))).toBe(false)
  })

  it('produces deterministic canonical Git JSON and PR bundles with strict import validation', () => {
    const specA: StackSpec = {
      version: 1,
      meta: { id: 'git-stack', title: 'Git Stack', targets: ['e1', 'android'] },
      initialCard: 'main',
      initialState: { b: 2, a: 1 },
      orchestrations: {},
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const specB: StackSpec = {
      cards: [{ blocks: [], title: 'Main', id: 'main' }],
      orchestrations: {},
      initialState: { a: 1, b: 2 },
      initialCard: 'main',
      meta: { targets: ['e1', 'android'], title: 'Git Stack', id: 'git-stack' },
      version: 1,
    }
    expect(serializeCanonicalStackJson(specA)).toBe(serializeCanonicalStackJson(specB))

    const bundle = buildGitStackBundle({
      spec: specA,
      buildVersion: '2.1.0',
      environment: 'JPY920',
      author: 'BA_USER',
      changelogNote: 'Added handheld scan card.',
    })
    expect(bundle.preflightPassed).toBe(true)
    expect(Object.keys(bundle.files)).toEqual([
      'stacks/git-stack/stack.json',
      'stacks/git-stack/omw-manifest.json',
      'stacks/git-stack/CNC_RUNBOOK.md',
      'stacks/git-stack/CHANGELOG.md',
      '.github/workflows/validate-e1-stacks.yml',
    ])

    const imported = importCanonicalStackJson(bundle.files['stacks/git-stack/stack.json']!)
    expect(imported.ok).toBe(true)
    expect(importCanonicalStackJson('{bad json').ok).toBe(false)
  })

  it('evaluates deterministic canary rollout buckets and aggregates anonymized fleet telemetry', () => {
    const b1 = computeRolloutBucket('ZEBRA-TC52-001', 'wh-transfer')
    const b2 = computeRolloutBucket('ZEBRA-TC52-001', 'wh-transfer')
    expect(b1).toBe(b2)
    expect(b1).toBeGreaterThanOrEqual(0)
    expect(b1).toBeLessThan(100)

    expect(
      isDeviceEligibleForRollout(
        'ZEBRA-PILOT-9',
        'wh-transfer',
        { ring: 'canary', percentage: 0, allowedDeviceIds: ['ZEBRA-PILOT-9'] },
        'JPD920',
      ),
    ).toBe(true)
    expect(
      isDeviceEligibleForRollout(
        'ZEBRA-OTHER',
        'wh-transfer',
        { ring: 'canary', percentage: 100, allowedEnvironments: ['JPY920'] },
        'JPD920',
      ),
    ).toBe(false)

    const collector = createFleetTelemetryCollector(50)
    collector.record({ orchestration: 'ORCH_A', durationMs: 120, outcome: 'success' })
    collector.record({ orchestration: 'ORCH_A', durationMs: 480, outcome: 'success' })
    collector.record({
      orchestration: 'ORCH_B',
      durationMs: 9000,
      outcome: 'unknown',
      timedOut: true,
    })

    const summary = collector.summarize()
    expect(summary.totalCalls).toBe(3)
    expect(summary.timeoutCount).toBe(1)
    expect(summary.overallP50Ms).toBe(480)
    expect(summary.overallP95Ms).toBe(9000)
    expect(summary.byOrchestration).toHaveLength(2)
  })

  it('persists DV/PY/PD profiles with HTTPS enforcement and enforces cryptographic signing for Production', async () => {
    const storeMap = new Map<string, string>()
    const fakeStore = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storeMap.set(k, v)
      },
    }
    saveEnvironmentProfiles(
      DEFAULT_ENVIRONMENT_PROFILES.map((p) =>
        p.id === 'PD' ? { ...p, aisBaseUrl: 'https://ais-pd.example.com' } : p,
      ),
      fakeStore,
    )
    const loaded = loadEnvironmentProfiles(fakeStore)
    const pdProfile = loaded.find((p) => p.id === 'PD')!
    expect(pdProfile.aisBaseUrl).toBe('https://ais-pd.example.com')

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'promo-app', title: 'Promo App' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {},
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    // Unsigned PD plan must be blocked
    const blocked = await buildPromotionPlan({
      spec,
      targetProfile: pdProfile,
      version: '1.0.0',
      releaseNotes: 'Initial PD release',
      cncReviewed: true,
      replaceLiveAcknowledged: false,
    })
    expect(blocked.ready).toBe(false)
    expect(blocked.blockers.some((b) => b.includes('Ed25519 signing private key'))).toBe(true)

    // Signed PD plan succeeds and produces an Ed25519 envelope + canary default ring
    const keys = generateEd25519SigningKeyPair()
    const ready = await buildPromotionPlan({
      spec,
      targetProfile: pdProfile,
      version: '1.0.0',
      releaseNotes: 'Initial PD release',
      cncReviewed: true,
      replaceLiveAcknowledged: false,
      signedBy: 'CNC_ADMIN',
      signing: { privateKeyHex: keys.privateKeyHex, keyId: 'pd-key-2026' },
    })
    expect(ready.ready).toBe(true)
    expect(ready.signedEnvelope?.format).toBe('e1-signed-stack-v2')
    expect(ready.signedEnvelope?.algorithm).toBe('Ed25519')
    expect(ready.signedEnvelope?.keyId).toBe('pd-key-2026')
    expect(ready.rolloutPolicy.ring).toBe('canary')
    expect(ready.rolloutPolicy.percentage).toBe(10)
  })
})
