import { createAisRestClient, OutcomeUnknownError } from '../packages/jde-ais/src/index.ts'
import { createAisTokenAuthClient } from '../packages/jde-ais/src/auth.ts'
import {
  CAPABILITIES_SERVICE,
  parseCapabilitiesResponse,
} from '../packages/jde-ais/src/discover.ts'
import {
  computeSourceFingerprint,
  parseOrchestrationMetadata,
  serializeOrchestrationMetadata,
  type OrchestrationDocument,
} from '../packages/jde-orchestrator/src/index.ts'
import type {
  StudioReadClient,
  StudioReadSession,
} from '../packages/jde-orchestrator/src/studio.ts'

import {
  createStudioWriteClient,
  isWriteAllowedEnvironment,
  reconcileAmbiguousStudioWrite,
  StudioConflictError,
} from '../packages/rondo-orchestrator/src/studio-write-client.ts'

// Gate 3 Verification Harness for `@tamesystems/jde-orchestrator` Studio write graduation.
// Proves all 4 safety invariants before write operations may be promoted out of Rondo into
// `@tamesystems/jde-orchestrator/studio`:
//   1. PY/PD environments block reserve/save/requestpublish by default (pre-dispatch).
//   2. Stale `sourceFingerprint` triggers optimistic concurrency `StudioConflictError` (pre-save).
//   3. Lossless round-trip (`reserve -> save -> requestpublish`) preserves `rawSnapshot` fields.
//   4. Ambiguous write replies (HTTP 500 / timeout) halt with `OutcomeUnknownError`, never
//      auto-replay, and reconcile cleanly via `reconcileAmbiguousStudioWrite`.

export interface Gate3CheckItem {
  readonly id: string
  readonly label: string
  readonly status: 'pass' | 'fail'
  readonly detail: string
}

export interface Gate3VerificationReport {
  readonly mode: 'offline-contract' | 'live-dv'
  readonly passed: boolean
  readonly checks: readonly Gate3CheckItem[]
}

const SAMPLE_RAW_META: Readonly<Record<string, unknown>> = {
  name: 'ORCH_GATE3_PROBE',
  description: 'Gate 3 round-trip verification fixture',
  vendorOpaqueExtension: { retained: true, version: 2 },
  orchestrationSteps: [
    {
      name: 'Step1_Lookup',
      type: 'DataRequest',
      description: 'Read F4101',
    },
  ],
}

const SAMPLE_DOC_OPTIONS = {
  omwObjectName: 'ORCH_260199999',
  name: 'ORCH_GATE3_PROBE',
  description: 'Gate 3 round-trip verification fixture',
  productCode: '55',
  category: 'Gate3',
  lifecycle: 'reserved' as const,
}

function makeFakeSession(environment: string): StudioReadSession {
  return {
    endpoint: 'https://ais.example.test',
    token: 'gate3-test-token',
    username: 'GATE3_TEST',
    environment,
    role: '*ALL',
    deviceName: 'rondo-gate3-probe',
  }
}

function makeStubReadClient(
  environment: string,
  getMeta: () => Readonly<Record<string, unknown>>,
): StudioReadClient {
  return {
    mode: 'live',
    environment,
    username: 'GATE3_TEST',
    endpoint: 'https://ais.example.test',
    async requestReadJson() {
      return {}
    },
    async getStudioVersion() {
      return {
        version: '9.2.26.2',
        toolsRelease: '9.2.26.2',
        raw: {},
      }
    },
    async getCategories() {
      return []
    },
    async listComponentTree() {
      return []
    },
    async getSingleUdo(udoType, omwObjectName) {
      return {
        omwObjectName,
        name: SAMPLE_DOC_OPTIONS.name,
        description: SAMPLE_DOC_OPTIONS.description,
        productCode: SAMPLE_DOC_OPTIONS.productCode,
        category: SAMPLE_DOC_OPTIONS.category,
        udoType,
        lifecycle: 'reserved',
        metaData: getMeta(),
        rawEnvelope: {},
      }
    },
    async getDependencies() {
      return []
    },
    async discoverOrchestrations() {
      return []
    },
    async getOpenApiCatalog() {
      return []
    },
    async getJasMonitorUrl() {
      return undefined
    },
    async getActionSecurity(udoType) {
      return {
        udoType,
        objectTypeEnabled: true,
        createAuthority: true,
        reserveAuthority: true,
        publishAuthority: true,
        shareAuthority: true,
      }
    },
    async getTableOrViewSchema() {
      return []
    },
    async getApplicationForms() {
      return []
    },
    async getApplicationVersions() {
      return []
    },
    async getFormSpecs() {
      return []
    },
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function checkProdWriteBlocked(): Promise<Gate3CheckItem> {
  let fetchCalls = 0
  const doc = parseOrchestrationMetadata(SAMPLE_RAW_META, SAMPLE_DOC_OPTIONS)
  const writer = createStudioWriteClient({
    session: makeFakeSession('JPD920'),
    readClient: makeStubReadClient('JPD920', () => SAMPLE_RAW_META),
    fetch: async () => {
      fetchCalls += 1
      return jsonResponse({ status: 'SUCCESS' })
    },
  })
  try {
    await writer.saveUdo('ORCH', doc)
    return {
      id: 'prod-write-block',
      label: 'PY/PD environments refuse Studio writes before dispatch',
      status: 'fail',
      detail: 'Expected JPD920 saveUdo to throw before dispatch',
    }
  } catch (error: unknown) {
    const blocked =
      !isWriteAllowedEnvironment('JPD920') &&
      !isWriteAllowedEnvironment('JPY920') &&
      !writer.canWriteInEnvironment &&
      fetchCalls === 0
    return {
      id: 'prod-write-block',
      label: 'PY/PD environments refuse Studio writes before dispatch',
      status: blocked ? 'pass' : 'fail',
      detail: blocked
        ? `Blocked pre-dispatch (${error instanceof Error ? error.message : String(error)})`
        : `Unexpected fetchCalls=${fetchCalls}`,
    }
  }
}

async function checkFingerprintConflict(): Promise<Gate3CheckItem> {
  const doc = parseOrchestrationMetadata(SAMPLE_RAW_META, SAMPLE_DOC_OPTIONS)
  let saveCalls = 0
  const mutatedServerMeta: Readonly<Record<string, unknown>> = {
    ...SAMPLE_RAW_META,
    description: 'Modified concurrently by another analyst',
  }
  const writer = createStudioWriteClient({
    session: makeFakeSession('JDV920'),
    readClient: makeStubReadClient('JDV920', () => mutatedServerMeta),
    fetch: async () => {
      saveCalls += 1
      return jsonResponse({ status: 'SUCCESS' })
    },
  })
  try {
    await writer.saveUdo('ORCH', doc)
    return {
      id: 'fingerprint-conflict',
      label: 'Stale sourceFingerprint blocks save before overwriting server state',
      status: 'fail',
      detail: 'Expected StudioConflictError',
    }
  } catch (error: unknown) {
    const ok = error instanceof StudioConflictError && saveCalls === 0
    return {
      id: 'fingerprint-conflict',
      label: 'Stale sourceFingerprint blocks save before overwriting server state',
      status: ok ? 'pass' : 'fail',
      detail: ok
        ? `StudioConflictError caught pre-save (expected ${error.expectedFingerprint}, server ${error.actualFingerprint})`
        : `Unexpected error or saveCalls=${saveCalls}`,
    }
  }
}

function extractRequestPathname(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return new URL(input).pathname
  }
  if (input instanceof URL) {
    return input.pathname
  }
  return new URL(input.url).pathname
}

async function checkLosslessWriteSequence(): Promise<Gate3CheckItem> {
  const doc: OrchestrationDocument = parseOrchestrationMetadata(SAMPLE_RAW_META, SAMPLE_DOC_OPTIONS)
  const serialized = serializeOrchestrationMetadata(doc)
  const reparsed = parseOrchestrationMetadata(serialized, SAMPLE_DOC_OPTIONS)
  const reserialized = serializeOrchestrationMetadata(reparsed)
  const preservedVendor =
    (reserialized['vendorOpaqueExtension'] as { retained?: boolean } | undefined)?.retained === true
  const stableFingerprint =
    computeSourceFingerprint(reserialized) === computeSourceFingerprint(serialized)

  const seenPaths: string[] = []
  const writer = createStudioWriteClient({
    session: makeFakeSession('JDV920'),
    readClient: makeStubReadClient('JDV920', () => SAMPLE_RAW_META),
    fetch: async (input) => {
      seenPaths.push(extractRequestPathname(input))
      return jsonResponse({ activeObject: { omwObjectName: doc.omwObjectName } })
    },
  })

  await writer.reserveUdo('ORCH', doc)
  await writer.saveUdo('ORCH', doc)
  await writer.requestPublish('ORCH', doc, 'Gate 3 verification note')

  const expectedOrder = ['/reserve/', '/save/', '/requestpublish/']
  const sequenceMatches =
    seenPaths.length === expectedOrder.length &&
    expectedOrder.every((part, idx) => seenPaths[idx]?.includes(part) === true)
  const ok = preservedVendor && stableFingerprint && reparsed.name === doc.name && sequenceMatches

  return {
    id: 'lossless-write-sequence',
    label: 'reserve -> save -> requestpublish preserves rawSnapshot and fingerprint',
    status: ok ? 'pass' : 'fail',
    detail: ok
      ? `Verified sequence (${seenPaths.join(' -> ')})`
      : `preservedVendor=${preservedVendor}, stableFingerprint=${stableFingerprint}, paths=${seenPaths.join(',')}`,
  }
}

async function checkAmbiguousWriteHalt(): Promise<Gate3CheckItem> {
  const baseline = parseOrchestrationMetadata(SAMPLE_RAW_META, SAMPLE_DOC_OPTIONS)
  const edited: OrchestrationDocument = {
    ...baseline,
    description: 'Updated description pending reconciliation',
  }
  const intendedMeta = serializeOrchestrationMetadata(edited)
  let saveAttempts = 0
  let serverCommitted = false

  const readClient = makeStubReadClient('JDV920', () =>
    serverCommitted ? intendedMeta : SAMPLE_RAW_META,
  )
  const writer = createStudioWriteClient({
    session: makeFakeSession('JDV920'),
    readClient,
    fetch: async () => {
      saveAttempts += 1
      serverCommitted = true
      return jsonResponse({ message: 'Gateway timeout after commit' }, 504)
    },
  })

  try {
    await writer.saveUdo('ORCH', edited)
    return {
      id: 'ambiguous-write-halt',
      label: 'Ambiguous write halts with OutcomeUnknownError, zero retries, and reconciles',
      status: 'fail',
      detail: 'Expected OutcomeUnknownError to be thrown',
    }
  } catch (error: unknown) {
    const reconciliation = await reconcileAmbiguousStudioWrite(
      readClient,
      'ORCH',
      edited.omwObjectName,
      edited,
    )
    const ok =
      error instanceof OutcomeUnknownError &&
      saveAttempts === 1 &&
      reconciliation.status === 'committed'
    return {
      id: 'ambiguous-write-halt',
      label: 'Ambiguous write halts with OutcomeUnknownError, zero retries, and reconciles',
      status: ok ? 'pass' : 'fail',
      detail: ok
        ? `Halted on OutcomeUnknownError after 1 attempt; reconciled as ${reconciliation.status}`
        : `Unexpected error/attempts=${saveAttempts}/reconciliation=${reconciliation.status}`,
    }
  }
}

/** Runs all 4 offline Gate 3 contract invariants for Studio writes. */
export async function runOfflineGate3Verification(): Promise<Gate3VerificationReport> {
  const checks = [
    await checkProdWriteBlocked(),
    await checkFingerprintConflict(),
    await checkLosslessWriteSequence(),
    await checkAmbiguousWriteHalt(),
  ]
  return {
    mode: 'offline-contract',
    passed: checks.every((item) => item.status === 'pass'),
    checks,
  }
}

async function runLiveDvProbe(options: {
  readonly aisUrl: string
  readonly username: string
  readonly password: string
  readonly environment: string
}): Promise<Gate3VerificationReport> {
  if (!isWriteAllowedEnvironment(options.environment)) {
    return {
      mode: 'live-dv',
      passed: false,
      checks: [
        {
          id: 'live-env-guard',
          label: 'Live Gate 3 probe refuses PY/PD environments',
          status: 'fail',
          detail: `Environment ${options.environment} is write-protected; run only against DV (e.g. JDV920).`,
        },
      ],
    }
  }
  const auth = createAisTokenAuthClient({
    baseUrl: options.aisUrl,
    environment: options.environment,
    deviceName: 'rondo-gate3-probe',
  })
  const session = await auth.login({
    username: options.username,
    password: options.password,
  })
  try {
    const client = createAisRestClient({
      baseUrl: options.aisUrl,
      auth: { mode: 'token', session },
    })
    const raw = await client.callAISService?.(CAPABILITIES_SERVICE, {}, { method: 'GET' })
    const capabilities = parseCapabilitiesResponse(raw)
    return {
      mode: 'live-dv',
      passed: capabilities.capabilities.length > 0,
      checks: [
        {
          id: 'live-dv-capabilities',
          label: `Connected to ${options.environment} and verified AIS capabilities`,
          status: capabilities.capabilities.length > 0 ? 'pass' : 'fail',
          detail: `Discovered ${capabilities.capabilities.length} AIS capabilities`,
        },
      ],
    }
  } finally {
    await auth.logout(session).catch(() => undefined)
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const aisUrl = args.find((arg) => arg.startsWith('--ais-url='))?.slice('--ais-url='.length)
  const report =
    aisUrl !== undefined
      ? await runLiveDvProbe({
          aisUrl,
          username: process.env['JDE_USER'] ?? '',
          password: process.env['JDE_PASSWORD'] ?? '',
          environment: process.env['JDE_ENV'] ?? 'JDV920',
        })
      : await runOfflineGate3Verification()

  for (const item of report.checks) {
    process.stdout.write(`[${item.status.toUpperCase()}] ${item.label} — ${item.detail}\n`)
  }
  if (!report.passed) {
    process.exitCode = 1
  }
}

if (import.meta.main) {
  void main()
}
