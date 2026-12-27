import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { browseResponse, createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it } from 'vite-plus/test'

import { buildSessionExecutionEnvelope } from './execution-envelope.ts'
import {
  DEFAULT_STACK_CATALOG_CONFIG,
  publishJdeStackSpec,
  rollbackJdeStackVersion,
  type PublishStackOptions,
  type RollbackStackOptions,
} from './jde-catalog.ts'
import {
  generateEd25519SigningKeyPair,
  signStackSpecEd25519,
  verifySignedStackEnvelope,
} from './spec-signing.ts'
import type { StackSpec } from './spec.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

const SPEC: StackSpec = {
  version: 1,
  meta: { id: 'guarantee-stack', title: 'Guarantee Stack' },
  initialCard: 'main',
  initialState: {},
  orchestrations: {},
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

function readInputs(call: { readonly payload?: unknown }): Record<string, string> {
  const payload = call.payload as
    | { readonly inputs?: readonly { readonly name: string; readonly value: string }[] }
    | undefined
  const inputs = payload?.inputs ?? []
  return Object.fromEntries(inputs.map((entry) => [entry.name, entry.value]))
}

interface FakeBackendOptions {
  readonly failPublish?: boolean
  readonly tamperPublishReadback?: boolean
  readonly tamperRollbackReadback?: boolean
  readonly skipPublishCatalogRow?: boolean
  readonly skipRollbackCatalogRow?: boolean
  readonly staleCatalogMoKey?: string
  readonly pointerOnlyRollback?: boolean
  readonly unversionedCatalogRow?: boolean
  readonly requiredCatalogRole?: string
}

interface FakeCatalogRow {
  version: string
  mediaObjectKey: string
}

function handleFakePublish(
  inputs: Record<string, string>,
  media: Map<string, string>,
  rows: Map<string, FakeCatalogRow>,
  options: FakeBackendOptions,
): unknown {
  if (options.failPublish === true) {
    throw new Error('Connection lost while publishing.')
  }
  const stackId = inputs['STACK_ID'] ?? ''
  const version = inputs['VERSION'] ?? ''
  const json = inputs['SPEC_JSON'] ?? ''
  media.set(`${stackId}_v${version}`, json)
  media.set(stackId, json)
  if (options.tamperPublishReadback === true) {
    media.set(`${stackId}_v${version}`, json.replace('Guarantee Stack', 'Tampered Stack'))
  }
  if (options.skipPublishCatalogRow !== true) {
    rows.set(stackId, {
      version,
      mediaObjectKey: options.staleCatalogMoKey ?? `${stackId}_v${version}`,
    })
  }
  return { jde__status: 'SUCCESS' }
}

function handleFakeRollback(
  inputs: Record<string, string>,
  media: Map<string, string>,
  rows: Map<string, FakeCatalogRow>,
  options: FakeBackendOptions,
): unknown {
  const stackId = inputs['STACK_ID'] ?? ''
  const targetVersion = inputs['TARGET_VERSION'] ?? ''
  const target = media.get(`${stackId}_v${targetVersion}`)
  if (target !== undefined && options.pointerOnlyRollback !== true) {
    media.set(stackId, target)
  }
  const moKey =
    options.staleCatalogMoKey ??
    (options.unversionedCatalogRow === true ? stackId : `${stackId}_v${targetVersion}`)
  if (options.tamperRollbackReadback === true) {
    media.set(moKey, 'tampered')
    media.set(stackId, 'tampered')
  }
  if (options.skipRollbackCatalogRow !== true) {
    rows.set(stackId, {
      version: targetVersion,
      mediaObjectKey: moKey,
    })
  }
  return { jde__status: 'SUCCESS' }
}

function createCatalogBackend(options: FakeBackendOptions = {}) {
  const media = new Map<string, string>()
  const rows = new Map<string, FakeCatalogRow>()
  const calls: { readonly name: string; readonly inputs: Record<string, string> }[] = []
  const fake = createFakeOrchestrationClient((call) => {
    const inputs = readInputs(call)
    calls.push({ name: call.orchestration, inputs })
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration) {
      return handleFakePublish(inputs, media, rows, options)
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.rollbackOrchestration) {
      return handleFakeRollback(inputs, media, rows, options)
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration) {
      return { text: media.get(inputs['NAME'] ?? '') ?? '' }
    }
    if (call.orchestration === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration) {
      if (
        options.requiredCatalogRole !== undefined &&
        inputs['ROLE'] !== options.requiredCatalogRole
      ) {
        return browseResponse(DEFAULT_STACK_CATALOG_CONFIG.stackListForm, [])
      }
      return browseResponse(
        DEFAULT_STACK_CATALOG_CONFIG.stackListForm,
        [...rows.entries()].map(([id, row]) => ({
          F55STACKS_KY: id,
          F55STACKS_DL01: SPEC.meta.title,
          F55STACKS_CAT: 'Operations',
          F55STACKS_OBNM: row.mediaObjectKey,
          F55STACKS_MODE: 'QUERY',
          F55STACKS_STAT: 'PUBLISHED',
          F55STACKS_VER: row.version,
        })),
      )
    }
    return {}
  })
  return { media, rows, calls, client: fake.client }
}

function publishOptions(
  client: ReturnType<typeof createFakeOrchestrationClient>['client'],
  overrides: Partial<PublishStackOptions> & Record<string, unknown> = {},
): PublishStackOptions {
  return {
    category: 'Operations',
    role: '*ALL',
    version: '1.0.0',
    environment: 'JDV920',
    journalStore: createMemoryJournalStore({ durability: 'strict' }),
    reviewedLiveText: null,
    ...overrides,
  } as unknown as PublishStackOptions
}

function rollbackOptions(
  overrides: Partial<RollbackStackOptions> & Record<string, unknown> = {},
): RollbackStackOptions {
  return {
    stackId: SPEC.meta.id,
    targetVersion: '2.0.0',
    role: '*ALL',
    environment: 'JDV920',
    journalStore: createMemoryJournalStore({ durability: 'strict' }),
    reviewedLiveText: null,
    ...overrides,
  } as unknown as RollbackStackOptions
}

describe('Studio catalog publish/rollback guarantees (R9-B)', () => {
  it('refuses publish when no durable journal port is provided and sends nothing', async () => {
    const backend = createCatalogBackend()
    const result = await publishJdeStackSpec(backend.client, SPEC, {
      category: 'Operations',
      role: '*ALL',
      version: '1.0.0',
      environment: 'JDV920',
      reviewedLiveText: null,
    } as unknown as PublishStackOptions)
    expect(result.status).toBe('failure')
    expect(result.message).toMatch(/durable/i)
    expect(backend.calls).toHaveLength(0)
  })

  it('uses one claim key per environment, target identity and stack shared by publish and rollback', async () => {
    const firstBackend = createCatalogBackend({ failPublish: true })
    const journalStore = createMemoryJournalStore({ durability: 'strict' })
    const first = await publishJdeStackSpec(
      firstBackend.client,
      SPEC,
      publishOptions(firstBackend.client, { journalStore, version: '1.0.0' }),
    )
    expect(first.status).toBe('unknown')

    const nextVersion = await publishJdeStackSpec(
      firstBackend.client,
      SPEC,
      publishOptions(firstBackend.client, { journalStore, version: '1.1.0' }),
    )
    expect(nextVersion.status).toBe('failure')
    const rollback = await rollbackJdeStackVersion(
      firstBackend.client,
      rollbackOptions({ journalStore, environment: 'JDV920' }),
    )
    expect(rollback.status).toBe('failure')
    expect(
      firstBackend.calls.filter(
        (call) => call.name === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
      ),
    ).toHaveLength(1)
    expect(
      firstBackend.calls.filter(
        (call) => call.name === DEFAULT_STACK_CATALOG_CONFIG.rollbackOrchestration,
      ),
    ).toHaveLength(0)

    const otherEnvBackend = createCatalogBackend()
    const otherEnv = await publishJdeStackSpec(
      otherEnvBackend.client,
      SPEC,
      publishOptions(otherEnvBackend.client, {
        journalStore,
        environment: 'JPY920',
        version: '1.0.0',
      }),
    )
    expect(otherEnv.status).toBe('success')
    expect(
      otherEnvBackend.calls.some(
        (call) => call.name === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration,
      ),
    ).toBe(true)
  })

  it('isolates catalog claims by target identity within the same environment', async () => {
    const journalStore = createMemoryJournalStore({ durability: 'strict' })
    const envA = {
      ...createMemoryStackRuntimeEnv('catalog-target-a', { effectMode: 'live' }),
      journalStore,
      mutationDurability: 'strict' as const,
      targetIdentity: 'target-a',
    }
    const envB = {
      ...createMemoryStackRuntimeEnv('catalog-target-b', { effectMode: 'live' }),
      journalStore,
      mutationDurability: 'strict' as const,
      targetIdentity: 'target-b',
    }
    const firstBackend = createCatalogBackend({ failPublish: true })
    const first = await publishJdeStackSpec(
      firstBackend.client,
      SPEC,
      publishOptions(firstBackend.client, { env: envA, journalStore: undefined }),
    )
    expect(first.status).toBe('unknown')

    const secondBackend = createCatalogBackend()
    const second = await publishJdeStackSpec(
      secondBackend.client,
      SPEC,
      publishOptions(secondBackend.client, { env: envB, journalStore: undefined }),
    )
    expect(second.status).toBe('success')
  })

  it('requires an explicit release version instead of silently reusing 1.0.0', async () => {
    const backend = createCatalogBackend()
    const result = await publishJdeStackSpec(
      backend.client,
      SPEC,
      publishOptions(backend.client, { version: '' }),
    )
    expect(result.status).toBe('failure')
    expect(result.message).toMatch(/version/i)
    expect(backend.calls).toHaveLength(0)
  })

  it('requires and applies Ed25519 signing for production catalog publishes', async () => {
    const backend = createCatalogBackend()
    const unsigned = await publishJdeStackSpec(
      backend.client,
      SPEC,
      publishOptions(backend.client, { environment: 'JPD920' }),
    )
    expect(unsigned.status).toBe('failure')
    expect(unsigned.message).toMatch(/Ed25519/i)
    expect(backend.calls).toHaveLength(0)

    const keys = generateEd25519SigningKeyPair()
    const signed = await publishJdeStackSpec(
      backend.client,
      SPEC,
      publishOptions(backend.client, {
        environment: 'JPD920',
        signing: { privateKeyHex: keys.privateKeyHex, keyId: 'studio-key' },
        verifyOptions: {
          publicKeys: { 'studio-key': keys.publicKeyHex },
          environment: 'JPD920',
        },
      }),
    )
    expect(signed.status).toBe('success')
    const stored = backend.media.get(`${SPEC.meta.id}_v1.0.0`) ?? ''
    const verified = await verifySignedStackEnvelope(JSON.parse(stored), {
      publicKeys: { 'studio-key': keys.publicKeyHex },
      environment: 'JPD920',
      requireSignature: true,
    })
    expect(verified.ok).toBe(true)
  })

  it('reports publish success only after reading back exactly the bytes written', async () => {
    const backend = createCatalogBackend({ tamperPublishReadback: true })
    const result = await publishJdeStackSpec(backend.client, SPEC, publishOptions(backend.client))
    expect(result.status).not.toBe('success')
    expect(result.message).toMatch(/read[- ]?back|match|stored/i)
    expect(
      backend.calls.some(
        (call) => call.name === DEFAULT_STACK_CATALOG_CONFIG.stackSpecOrchestration,
      ),
    ).toBe(true)
  })

  it('reports rollback success only after reading back exactly the restored bytes', async () => {
    const backend = createCatalogBackend({ tamperRollbackReadback: true })
    const targetText = JSON.stringify(SPEC)
    const liveText = JSON.stringify({
      ...SPEC,
      meta: { ...SPEC.meta, title: 'Live Stack' },
    })
    backend.media.set(SPEC.meta.id, liveText)
    backend.media.set(`${SPEC.meta.id}_v2.0.0`, targetText)
    const result = await rollbackJdeStackVersion(
      backend.client,
      rollbackOptions({ reviewedLiveText: liveText }),
    )
    expect(result.status).not.toBe('success')
    expect(result.message).toMatch(/read[- ]?back|match|restored/i)
  })

  it('refuses publish and rollback when the live revision changed since review', async () => {
    const backend = createCatalogBackend()
    const reviewedText = JSON.stringify(SPEC)
    const changedText = JSON.stringify({
      ...SPEC,
      meta: { ...SPEC.meta, title: 'Changed Externally' },
    })
    backend.media.set(SPEC.meta.id, changedText)
    const publish = await publishJdeStackSpec(
      backend.client,
      SPEC,
      publishOptions(backend.client, { reviewedLiveText: reviewedText }),
    )
    expect(publish.status).toBe('failure')
    expect(publish.message).toMatch(/changed since review|live revision/i)
    expect(
      backend.calls.some((call) => call.name === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration),
    ).toBe(false)

    backend.media.set(`${SPEC.meta.id}_v2.0.0`, reviewedText)
    const rollback = await rollbackJdeStackVersion(
      backend.client,
      rollbackOptions({ reviewedLiveText: reviewedText }),
    )
    expect(rollback.status).toBe('failure')
    expect(rollback.message).toMatch(/changed since review|live revision/i)
    expect(
      backend.calls.some(
        (call) => call.name === DEFAULT_STACK_CATALOG_CONFIG.rollbackOrchestration,
      ),
    ).toBe(false)
  })

  it('refuses publish when nothing was live at review but a live revision exists before dispatch', async () => {
    const backend = createCatalogBackend()
    const liveText = JSON.stringify(SPEC)
    backend.media.set(SPEC.meta.id, liveText)
    const result = await publishJdeStackSpec(
      backend.client,
      SPEC,
      publishOptions(backend.client, { reviewedLiveText: null }),
    )
    expect(result.status).toBe('failure')
    expect(result.message).toMatch(/changed since review|live revision/i)
    expect(
      backend.calls.some((call) => call.name === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration),
    ).toBe(false)
  })

  it('refuses publish when the reviewed live text is omitted instead of skipping the live check', async () => {
    const backend = createCatalogBackend()
    backend.media.set(SPEC.meta.id, JSON.stringify(SPEC))
    const omittedOptions: Record<string, unknown> = { ...publishOptions(backend.client) }
    delete omittedOptions['reviewedLiveText']
    const result = await publishJdeStackSpec(
      backend.client,
      SPEC,
      omittedOptions as unknown as PublishStackOptions,
    )
    expect(result.status).toBe('failure')
    expect(result.message).toMatch(/changed since review|live revision/i)
    expect(
      backend.calls.some((call) => call.name === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration),
    ).toBe(false)
  })

  it('refuses a publish whose declared target environment differs from the actual session envelope', async () => {
    const backend = createCatalogBackend()
    const e1: EnterpriseOne = {
      user: { userId: 'DEV_BA', environment: 'JDV920' },
      client: backend.client,
    }
    const envelope = buildSessionExecutionEnvelope({ spec: SPEC, enterpriseOne: e1 })
    const keys = generateEd25519SigningKeyPair()
    const result = await publishJdeStackSpec(backend.client, SPEC, {
      category: 'Operations',
      role: '*ALL',
      version: '1.0.0',
      environment: 'JPD920',
      signing: { privateKeyHex: keys.privateKeyHex, keyId: 'studio-key' },
      expectedEnvelope: envelope,
      currentEnvelope: envelope,
      journalStore: createMemoryJournalStore({ durability: 'strict' }),
      reviewedLiveText: null,
    } as unknown as PublishStackOptions)
    expect(result.status).toBe('failure')
    expect(result.message).toMatch(/environment|context mismatch/i)
    expect(
      backend.calls.some((call) => call.name === DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration),
    ).toBe(false)
  })

  it('requires CatalogJournalPort on PublishStackOptions and RollbackStackOptions at compile time while failing closed at runtime', async () => {
    const backend = createCatalogBackend()

    const publishMissingBoth = await publishJdeStackSpec(
      backend.client,
      SPEC,
      // @ts-expect-error CatalogJournalPort requires env or journalStore on PublishStackOptions
      {
        category: 'Operations',
        role: '*ALL',
        version: '1.0.0',
        environment: 'JDV920',
        reviewedLiveText: null,
      },
    )
    expect(publishMissingBoth.status).toBe('failure')
    expect(publishMissingBoth.message).toMatch(/durable/i)

    const publishUndefinedBoth = await publishJdeStackSpec(
      backend.client,
      SPEC,
      // @ts-expect-error CatalogJournalPort rejects omitting both ports as undefined
      {
        category: 'Operations',
        role: '*ALL',
        version: '1.0.0',
        environment: 'JDV920',
        env: undefined,
        journalStore: undefined,
        reviewedLiveText: null,
      },
    )
    expect(publishUndefinedBoth.status).toBe('failure')
    expect(publishUndefinedBoth.message).toMatch(/durable/i)

    const rollbackMissingBoth = await rollbackJdeStackVersion(
      backend.client,
      // @ts-expect-error CatalogJournalPort requires env or journalStore on RollbackStackOptions
      {
        stackId: SPEC.meta.id,
        targetVersion: '1.0.0',
        role: '*ALL',
        environment: 'JDV920',
        reviewedLiveText: null,
      },
    )
    expect(rollbackMissingBoth.status).toBe('failure')
    expect(rollbackMissingBoth.message).toMatch(/durable/i)

    const rollbackUndefinedBoth = await rollbackJdeStackVersion(
      backend.client,
      // @ts-expect-error CatalogJournalPort rejects omitting both ports as undefined
      {
        stackId: SPEC.meta.id,
        targetVersion: '1.0.0',
        role: '*ALL',
        environment: 'JDV920',
        env: undefined,
        journalStore: undefined,
        reviewedLiveText: null,
      },
    )
    expect(rollbackUndefinedBoth.status).toBe('failure')
    expect(rollbackUndefinedBoth.message).toMatch(/durable/i)
    expect(backend.calls).toHaveLength(0)
  })

  it('requires VerifyStackEnvelopeOptions on verifySignedStackEnvelope at compile time while failing closed at runtime', async () => {
    const keys = generateEd25519SigningKeyPair()
    const signedEnvelope = signStackSpecEd25519(SPEC, {
      privateKeyHex: keys.privateKeyHex,
      keyId: 'studio-key',
      version: '1.0.0',
      environment: 'JPD920',
    })

    // @ts-expect-error verifySignedStackEnvelope requires explicit options argument
    const omittedUnsigned = await verifySignedStackEnvelope(SPEC)
    expect(omittedUnsigned.ok).toBe(false)

    // @ts-expect-error verifySignedStackEnvelope requires explicit options argument
    const omittedSigned = await verifySignedStackEnvelope(signedEnvelope)
    expect(omittedSigned.ok).toBe(false)

    for (const options of [
      {},
      { environment: '' },
      { environment: 'CUSTOM920' },
      { environment: 'JPD920' },
    ]) {
      const unsignedRes = await verifySignedStackEnvelope(SPEC, options)
      expect(unsignedRes.ok).toBe(false)
      const unverifiedRes = await verifySignedStackEnvelope(signedEnvelope, options)
      expect(unverifiedRes.ok).toBe(false)
    }
  })

  it('settles publish and rollback to unknown and retains blocking claim when F55STACKS catalog row stays stale', async () => {
    // Publish partial commit: Media Object v2.0.0 is written, but F55STACKS still points to v1.0.0.
    const pubBackend = createCatalogBackend({ skipPublishCatalogRow: true })
    const v1Json = JSON.stringify(SPEC)
    pubBackend.media.set(SPEC.meta.id, v1Json)
    pubBackend.media.set(`${SPEC.meta.id}_v1.0.0`, v1Json)
    pubBackend.rows.set(SPEC.meta.id, {
      version: '1.0.0',
      mediaObjectKey: `${SPEC.meta.id}_v1.0.0`,
    })
    const pubStore = createMemoryJournalStore({ durability: 'strict' })

    const partialPublish = await publishJdeStackSpec(
      pubBackend.client,
      { ...SPEC, meta: { ...SPEC.meta, title: 'Guarantee Stack v2' } },
      publishOptions(pubBackend.client, {
        version: '2.0.0',
        journalStore: pubStore,
        reviewedLiveText: v1Json,
      }),
    )
    expect(partialPublish.status).toBe('unknown')
    expect(partialPublish.message).toMatch(/F55STACKS.*1\.0\.0.*2\.0\.0/i)
    expect(partialPublish.token).toBeDefined()
    expect(await pubStore.read(partialPublish.token!.scopeKey)).toMatchObject({
      status: 'uncertain',
    })

    // Rollback partial commit: active Media Object reverts to v1.0.0, but F55STACKS still points to v2.0.0.
    const rbBackend = createCatalogBackend({ skipRollbackCatalogRow: true })
    const v2Json = JSON.stringify({ ...SPEC, meta: { ...SPEC.meta, title: 'Guarantee Stack v2' } })
    rbBackend.media.set(`${SPEC.meta.id}_v1.0.0`, v1Json)
    rbBackend.media.set(`${SPEC.meta.id}_v2.0.0`, v2Json)
    rbBackend.media.set(SPEC.meta.id, v2Json)
    rbBackend.rows.set(SPEC.meta.id, { version: '2.0.0', mediaObjectKey: `${SPEC.meta.id}_v2.0.0` })
    const rbStore = createMemoryJournalStore({ durability: 'strict' })

    const partialRollback = await rollbackJdeStackVersion(
      rbBackend.client,
      rollbackOptions({
        targetVersion: '1.0.0',
        journalStore: rbStore,
        reviewedLiveText: v2Json,
      }),
    )
    expect(partialRollback.status).toBe('unknown')
    expect(partialRollback.message).toMatch(/F55STACKS.*2\.0\.0.*1\.0\.0/i)
    expect(partialRollback.token).toBeDefined()
    expect(await rbStore.read(partialRollback.token!.scopeKey)).toMatchObject({
      status: 'uncertain',
    })

    // Stale MO pointer on F55STACKS (version updated to 2.0.0, but MO pointer still points to v1.0.0).
    const pointerBackend = createCatalogBackend({ staleCatalogMoKey: `${SPEC.meta.id}_v1.0.0` })
    pointerBackend.media.set(SPEC.meta.id, v1Json)
    pointerBackend.media.set(`${SPEC.meta.id}_v1.0.0`, v1Json)
    const pointerResult = await publishJdeStackSpec(
      pointerBackend.client,
      { ...SPEC, meta: { ...SPEC.meta, title: 'Guarantee Stack v2' } },
      publishOptions(pointerBackend.client, {
        version: '2.0.0',
        reviewedLiveText: v1Json,
      }),
    )
    expect(pointerResult.status).toBe('unknown')
    expect(pointerResult.message).toMatch(/F55STACKS.*Media Object/i)
  })

  it('verifies role-scoped and pointer-only rollbacks via F55STACKS while still checking unversioned targets (A14-3)', async () => {
    const v1Json = JSON.stringify(SPEC)
    const v2Json = JSON.stringify({ ...SPEC, meta: { ...SPEC.meta, title: 'Guarantee Stack v2' } })

    // 1. Role-scoped pointer-only rollback: F55STACKS only returns rows for WH_OP, and
    // E1STACKS_ORCH_ROLLBACK re-points OBNM to _v1.0.0 without overwriting unversioned stackId.
    const roleBackend = createCatalogBackend({
      pointerOnlyRollback: true,
      requiredCatalogRole: 'WH_OP',
    })
    roleBackend.media.set(`${SPEC.meta.id}_v1.0.0`, v1Json)
    roleBackend.media.set(`${SPEC.meta.id}_v2.0.0`, v2Json)
    roleBackend.media.set(SPEC.meta.id, v2Json)
    roleBackend.rows.set(SPEC.meta.id, {
      version: '2.0.0',
      mediaObjectKey: `${SPEC.meta.id}_v2.0.0`,
    })

    const roleRollback = await rollbackJdeStackVersion(
      roleBackend.client,
      rollbackOptions({
        targetVersion: '1.0.0',
        role: 'WH_OP',
        reviewedLiveText: v2Json,
      }),
    )
    expect(roleRollback.status).toBe('success')
    expect(roleBackend.media.get(SPEC.meta.id)).toBe(v2Json)
    expect(
      roleBackend.calls.some(
        (c) =>
          c.name === DEFAULT_STACK_CATALOG_CONFIG.stackListOrchestration &&
          c.inputs['ROLE'] === 'WH_OP',
      ),
    ).toBe(true)

    // 2. Unversioned-object rollback still catches tampered bytes at stackId.
    const unversionedBackend = createCatalogBackend({
      unversionedCatalogRow: true,
      tamperRollbackReadback: true,
    })
    unversionedBackend.media.set(`${SPEC.meta.id}_v1.0.0`, v1Json)
    unversionedBackend.media.set(SPEC.meta.id, v2Json)
    const tamperedUnversioned = await rollbackJdeStackVersion(
      unversionedBackend.client,
      rollbackOptions({
        targetVersion: '1.0.0',
        role: '*ALL',
        reviewedLiveText: v2Json,
      }),
    )
    expect(tamperedUnversioned.status).toBe('unknown')
    expect(tamperedUnversioned.message).toMatch(/Media Object.*did not match/i)
  })
})
