import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createAisRestClient, isOutcomeUnknownError } from '../packages/jde-ais/src/index.ts'
import { createAisTokenAuthClient } from '../packages/jde-ais/src/auth.ts'
import {
  CAPABILITIES_SERVICE,
  parseCapabilitiesResponse,
} from '../packages/jde-ais/src/discover.ts'
import type { FetchLike } from '../packages/jde-ais/src/transport-types.ts'
import {
  computeSourceFingerprint,
  parseOrchestrationMetadata,
  serializeOrchestrationMetadata,
  type OrchestrationDocument,
} from '../packages/jde-orchestrator/src/index.ts'
import {
  createStudioReadClient,
  createStudioWriteClient,
  isWriteAllowedEnvironment,
  reconcileAmbiguousStudioWrite,
  STUDIO_AUTH_DEVICE,
  StudioConflictError,
  type StudioReadClient,
  type StudioReadSession,
  type StudioWritePolicy,
} from '../packages/jde-orchestrator/src/studio.ts'

// Gate 3 Verification Harness for `@tamesystems/jde-orchestrator` Studio write graduation.
// Proves all 4 offline contract invariants and, with `--live`, executes a zero-residue
// live round-trip against a disposable DV / Pristine Sandbox EnterpriseOne AIS server:
//   1. PY/PD environments block reserve/save/requestpublish by default (pre-dispatch).
//   2. Stale `sourceFingerprint` triggers optimistic concurrency `StudioConflictError` (pre-save).
//   3. Lossless round-trip preserves metadata and fingerprint across live save -> getSingle.
//   4. Ambiguous write replies halt with `OutcomeUnknownError` and reconcile cleanly via
//      `reconcileAmbiguousStudioWrite` (`committed` vs `diverged`).
//   5. Live probe deletes its throwaway `ZZ_RONDO_GATE3_*` Personal UDO and verifies exact
//      pre/post-run `ORCH` catalog count parity (zero residue).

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
      type: 'ServiceRequest',
      subType: 'DATA_REQUEST',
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

const LIVE_SANDBOX_POLICY: StudioWritePolicy = {
  // Permits DV/DEV/SANDBOX and Oracle Pristine Sandbox (JPS*) while still strictly blocking PY/PD.
  allowedEnvironmentPattern: /^(?:J?DV|J?PS|DEV|SANDBOX)/i,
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
    async getSchedulerData() {
      throw new Error('The Gate 3 write fixture does not provide scheduler data.')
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
      const metaData = getMeta()
      return {
        omwObjectName,
        name: SAMPLE_DOC_OPTIONS.name,
        description:
          typeof metaData['description'] === 'string'
            ? metaData['description']
            : SAMPLE_DOC_OPTIONS.description,
        productCode: SAMPLE_DOC_OPTIONS.productCode,
        category: SAMPLE_DOC_OPTIONS.category,
        udoType,
        lifecycle: 'reserved',
        metaData,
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
    async getInputs() {
      return []
    },
    async getStepInputs() {
      return []
    },
    async getAvailableOutputs() {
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
      isOutcomeUnknownError(error) && saveAttempts === 1 && reconciliation.status === 'committed'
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

function parseDotEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) {
    return {}
  }
  const out: Record<string, string> = {}
  for (const rawLine of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) {
      continue
    }
    const eq = line.indexOf('=')
    if (eq <= 0) {
      continue
    }
    const key = line.slice(0, eq).trim()
    let val = line.slice(eq + 1).trim()
    if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
      val = val.slice(1, -1)
    }
    out[key] = val
  }
  return out
}

function isLocalhostUrl(url: string): boolean {
  const { hostname } = new URL(url)
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
}

function extractRequestUrlString(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input
  }
  if (input instanceof URL) {
    return input.href
  }
  return input.url
}

function createLocalhostInsecureCurlFetch(): typeof globalThis.fetch {
  return async (input, init) => {
    const url = extractRequestUrlString(input)
    if (!isLocalhostUrl(url)) {
      throw new Error(`Refusing insecure TLS for non-localhost URL: ${url}`)
    }
    const method = (init?.method ?? 'GET').toUpperCase()
    const args: string[] = ['-sS', '-k', '-w', '\n%{http_code}', '-X', method]
    for (const [k, v] of new Headers(init?.headers).entries()) {
      args.push('-H', `${k}: ${v}`)
    }
    const bodyText = typeof init?.body === 'string' ? init.body : undefined
    if (bodyText !== undefined) {
      args.push('--data-binary', '@-')
    }
    args.push(url)
    const raw = execFileSync('curl', args, {
      encoding: 'utf8',
      input: bodyText,
      maxBuffer: 16 * 1024 * 1024,
    })
    const split = raw.lastIndexOf('\n')
    const body = split >= 0 ? raw.slice(0, split) : ''
    const status = Number(split >= 0 ? raw.slice(split + 1).trim() : '0')
    return new Response(body, {
      status: status || 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}

async function deleteProbePersonalUdo(options: {
  readonly origin: string
  readonly session: StudioReadSession
  readonly omwObjectName: string
  readonly name: string
  readonly tokenProjectName: string
  readonly fetchFn: typeof globalThis.fetch
}): Promise<void> {
  const headers = {
    Accept: 'application/json',
    'Accept-Encoding': 'identity',
    'Content-Type': 'application/json',
    'jde-AIS-Auth': options.session.token,
    'jde-AIS-Auth-Device': options.session.deviceName ?? STUDIO_AUTH_DEVICE,
    'jde-User-Name': options.session.username,
  }
  const delRes = await options.fetchFn(
    `${options.origin}/jderest/studio/udo/delete/ORCH/${encodeURIComponent(options.omwObjectName)}`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: options.name,
        user: options.session.username,
        tokenProjectName: options.tokenProjectName || options.session.username,
      }),
    },
  )
  if (!delRes.ok) {
    throw new Error(`Delete probe UDO ${options.omwObjectName} failed with HTTP ${delRes.status}`)
  }
  await options.fetchFn(`${options.origin}/jderest/studio/clearAllUserCaches`, {
    method: 'POST',
    headers,
    body: '{}',
  })
}

async function checkLiveConflictOnProbe(
  writer: ReturnType<typeof createStudioWriteClient>,
  liveDoc: OrchestrationDocument,
): Promise<Gate3CheckItem> {
  try {
    await writer.saveUdo('ORCH', { ...liveDoc, sourceFingerprint: 'stale-fp-00000000' })
    return {
      id: 'live-fingerprint-conflict',
      label: 'Live stale sourceFingerprint blocks save with StudioConflictError',
      status: 'fail',
      detail: 'Expected StudioConflictError',
    }
  } catch (caught: unknown) {
    if (caught instanceof StudioConflictError) {
      const matched = caught.actualFingerprint === liveDoc.sourceFingerprint
      return {
        id: 'live-fingerprint-conflict',
        label: 'Live stale sourceFingerprint blocks save with StudioConflictError',
        status: matched ? 'pass' : 'fail',
        detail: `StudioConflictError pre-save (expected stale-fp-00000000, server ${caught.actualFingerprint})`,
      }
    }
    return {
      id: 'live-fingerprint-conflict',
      label: 'Live stale sourceFingerprint blocks save with StudioConflictError',
      status: 'fail',
      detail: `Unexpected error: ${caught instanceof Error ? caught.message : String(caught)}`,
    }
  }
}

function readTokenProjectName(rawEnvelope: unknown, fallback: string): string {
  if (rawEnvelope !== null && typeof rawEnvelope === 'object' && !Array.isArray(rawEnvelope)) {
    const val = (rawEnvelope as Readonly<Record<string, unknown>>)['tokenProjectName']
    if (typeof val === 'string' && val.trim() !== '') {
      return val.trim()
    }
  }
  return fallback
}

async function runLiveStudioRoundTripChecks(options: {
  readonly origin: string
  readonly session: StudioReadSession
  readonly readClient: StudioReadClient
  readonly fetchFn: typeof globalThis.fetch
}): Promise<readonly Gate3CheckItem[]> {
  const checks: Gate3CheckItem[] = []
  const writer = createStudioWriteClient({
    session: options.session,
    readClient: options.readClient,
    policy: LIVE_SANDBOX_POLICY,
    fetch: options.fetchFn,
  })

  const baselineTree = await options.readClient.listComponentTree('orchestration')
  const baselineCount = baselineTree.length
  const sampleItem = baselineTree[0]
  if (sampleItem === undefined) {
    throw new Error('Expected at least 1 orchestration in catalog to clone for Gate 3 round-trip')
  }
  const sampleSingle = await options.readClient.getSingleUdo('ORCH', sampleItem.omwObjectName)
  const sampleParsed = parseOrchestrationMetadata(sampleSingle.metaData, {
    omwObjectName: sampleSingle.omwObjectName,
    name: sampleSingle.name,
    description: sampleSingle.description,
    productCode: sampleSingle.productCode,
    category: sampleSingle.category,
    lifecycle: sampleSingle.lifecycle,
  })
  const probeName = `ZZ_RONDO_GATE3_${Date.now().toString(36).toUpperCase()}`
  const initialDoc = parseOrchestrationMetadata(
    {
      ...sampleSingle.metaData,
      omwObjectName: '',
      name: probeName,
      shortDesc: 'Zero-residue Gate 3 live probe (initial)',
    },
    {
      omwObjectName: '',
      name: probeName,
      description: 'Zero-residue Gate 3 live probe (initial)',
      productCode: '55',
      category: '',
      lifecycle: 'personal',
    },
  )

  let createdId: string | undefined
  let tokenProjectName = options.session.username

  try {
    const created = await writer.saveUdo('ORCH', initialDoc)
    createdId = created.omwObjectName
    const fetched = await options.readClient.getSingleUdo('ORCH', createdId)
    tokenProjectName = readTokenProjectName(fetched.rawEnvelope, tokenProjectName)
    const liveDoc = parseOrchestrationMetadata(fetched.metaData, {
      omwObjectName: fetched.omwObjectName,
      name: fetched.name,
      description: fetched.description,
      productCode: fetched.productCode,
      category: fetched.category,
      lifecycle: fetched.lifecycle,
    })
    const inputsPreserved = liveDoc.inputs.length === sampleParsed.inputs.length
    const stepsPreserved = liveDoc.steps.length === sampleParsed.steps.length
    checks.push({
      id: 'live-create-and-roundtrip',
      label:
        'Live multi-step clone -> save -> getSingle round-trip preserves inputs, steps, and identity',
      status: createdId !== '' && inputsPreserved && stepsPreserved ? 'pass' : 'fail',
      detail: `Created ${createdId} from ${sampleItem.omwObjectName} (inputs=${liveDoc.inputs.length}/${sampleParsed.inputs.length}, steps=${liveDoc.steps.length}/${sampleParsed.steps.length}, fp=${liveDoc.sourceFingerprint})`,
    })
    checks.push(await checkLiveConflictOnProbe(writer, liveDoc))

    const editedDoc: OrchestrationDocument = {
      ...liveDoc,
      description: 'Zero-residue Gate 3 live probe (updated)',
    }
    const updated = await writer.saveUdo('ORCH', editedDoc)
    const committedRec = await reconcileAmbiguousStudioWrite(
      options.readClient,
      'ORCH',
      createdId,
      editedDoc,
    )
    const divergedRec = await reconcileAmbiguousStudioWrite(
      options.readClient,
      'ORCH',
      createdId,
      liveDoc,
    )
    const updateOk =
      updated.newFingerprint !== '' &&
      committedRec.status === 'committed' &&
      divergedRec.status === 'diverged'
    checks.push({
      id: 'live-update-and-reconcile',
      label: 'Live saveUdo updates fingerprint and reconciles committed vs diverged state',
      status: updateOk ? 'pass' : 'fail',
      detail: `newFp=${updated.newFingerprint}, committed=${committedRec.status}, preEdit=${divergedRec.status}`,
    })
  } finally {
    if (createdId !== undefined) {
      await deleteProbePersonalUdo({
        origin: options.origin,
        session: options.session,
        omwObjectName: createdId,
        name: probeName,
        tokenProjectName,
        fetchFn: options.fetchFn,
      })
    }
  }

  const afterTree = await options.readClient.listComponentTree('orchestration')
  const residual = afterTree.filter((item) => item.name.startsWith('ZZ_RONDO_GATE3_'))
  const zeroResidue = afterTree.length === baselineCount && residual.length === 0
  checks.push({
    id: 'live-zero-residue',
    label: 'Zero-residue cleanup restores exact baseline ORCH count',
    status: zeroResidue ? 'pass' : 'fail',
    detail: `baseline=${baselineCount}, after=${afterTree.length}, residualProbes=${residual.length}`,
  })
  return checks
}

async function runLiveDvProbe(options: {
  readonly aisUrl: string
  readonly username: string
  readonly password: string
  readonly environment: string
  readonly insecureLocalTls: boolean
}): Promise<Gate3VerificationReport> {
  if (!isWriteAllowedEnvironment(options.environment, LIVE_SANDBOX_POLICY)) {
    return {
      mode: 'live-dv',
      passed: false,
      checks: [
        {
          id: 'live-env-guard',
          label: 'Live Gate 3 probe refuses PY/PD environments',
          status: 'fail',
          detail: `Environment ${options.environment} is write-protected; run only against DV or Pristine Sandbox (JDV*/JPS*).`,
        },
      ],
    }
  }

  const fetchFn =
    options.insecureLocalTls && isLocalhostUrl(options.aisUrl)
      ? createLocalhostInsecureCurlFetch()
      : globalThis.fetch
  const origin = options.aisUrl.replace(/\/+$/, '').replace(/\/jderest$/i, '')

  const auth = createAisTokenAuthClient({
    baseUrl: origin,
    environment: options.environment,
    deviceName: STUDIO_AUTH_DEVICE,
    fetch: fetchFn as unknown as FetchLike,
  })
  const authSession = await auth.login({
    username: options.username,
    password: options.password,
  })

  const checks: Gate3CheckItem[] = []
  try {
    const restClient = createAisRestClient({
      baseUrl: origin,
      auth: { mode: 'token', session: authSession },
      fetch: fetchFn as unknown as FetchLike,
    })
    const rawCap = await restClient.callAISService?.(CAPABILITIES_SERVICE, {}, { method: 'GET' })
    const capabilities = parseCapabilitiesResponse(rawCap)
    checks.push({
      id: 'live-ais-capabilities',
      label: `Authenticated to ${options.environment} and verified AIS capabilities`,
      status: capabilities.capabilities.length > 0 ? 'pass' : 'fail',
      detail: `AIS capabilities=${capabilities.capabilities.length}`,
    })

    const studioSession: StudioReadSession = {
      endpoint: origin,
      token: authSession.token,
      username: options.username,
      environment: options.environment,
      role: authSession.user.role || '*ALL',
      deviceName: STUDIO_AUTH_DEVICE,
    }
    const readClient = createStudioReadClient({
      session: studioSession,
      fetch: fetchFn as unknown as FetchLike,
    })
    const version = await readClient.getStudioVersion()
    const sec = await readClient.getActionSecurity('ORCH')
    checks.push({
      id: 'live-studio-version-and-security',
      label: 'Verified Studio version and ORCH UDO action security',
      status:
        version.version !== '' && sec.objectTypeEnabled && sec.createAuthority ? 'pass' : 'fail',
      detail: `Studio=${version.version}, create=${sec.createAuthority}, reserve=${sec.reserveAuthority}, publish=${sec.publishAuthority}`,
    })

    const roundTripChecks = await runLiveStudioRoundTripChecks({
      origin,
      session: studioSession,
      readClient,
      fetchFn,
    })
    checks.push(...roundTripChecks)
  } finally {
    await auth.logout(authSession).catch(() => undefined)
  }

  return {
    mode: 'live-dv',
    passed: checks.every((item) => item.status === 'pass'),
    checks,
  }
}

function resolveLiveCliConfig(args: readonly string[]): {
  readonly aisUrl: string
  readonly username: string
  readonly password: string
  readonly environment: string
  readonly insecureLocalTls: boolean
} {
  const fileEnv = parseDotEnvFile(resolve('.env.local'))
  const read = (key: string): string => process.env[key] ?? fileEnv[key] ?? ''
  const aisUrl =
    args.find((arg) => arg.startsWith('--ais-url='))?.slice('--ais-url='.length) ?? read('AIS_URL')
  const environment =
    args.find((arg) => arg.startsWith('--env='))?.slice('--env='.length) ??
    (read('JDE_ENV') || read('AIS_ENV') || 'JDV920')
  return {
    aisUrl,
    username: read('JDE_USER') || read('AIS_USERNAME'),
    password: read('JDE_PASSWORD') || read('AIS_PASSWORD'),
    environment,
    insecureLocalTls: read('AIS_INSECURE_TLS').toLowerCase() === 'true',
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const isLive = args.includes('--live') || args.some((arg) => arg.startsWith('--ais-url='))
  const report = isLive
    ? await runLiveDvProbe(resolveLiveCliConfig(args))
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
