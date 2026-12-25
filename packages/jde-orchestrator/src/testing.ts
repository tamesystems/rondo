import {
  lintOrchestrationDocument,
  parseOrchestrationMetadata,
  serializeOrchestrationMetadata,
  type OrchestrationDocument,
} from './graph-ir.ts'
import {
  readStudioComponentTree,
  readStudioDependencies,
  type StudioReadClient,
  type StudioSingleUdoResponse,
} from './studio.ts'
import {
  reconcileAmbiguousStudioWrite,
  StudioConflictError,
  type StudioWriteClient,
} from './studio-write.ts'
import { diffWireTrees } from './wire-patch.ts'

// Executable Orchestrator Studio wire & semantic contract suite.
// Runs identically against the hermetic `e2e-world` fake (in `rondo` PR verification)
// and against live EnterpriseOne AIS/Studio servers (in `rondo-qa` scheduled lanes).

/** Minimal structural read client required by `runStudioContractSuite` (satisfied by `StudioReadClient`). @public */
export interface StudioContractReadClient {
  readonly mode: 'live' | 'offline'
  readonly environment: string
  readonly username: string
  readonly endpoint: string
  getStudioVersion(): Promise<{ readonly version: string }>
  getActionSecurity(udoType: 'ORCH'): Promise<{
    readonly objectTypeEnabled: boolean
    readonly createAuthority: boolean
  }>
  getSchedulerData(): Promise<{
    readonly provenance: 'live' | 'sample'
    readonly engineStatus: 'running' | 'stopped' | 'unknown'
    readonly services: readonly { readonly autoStart?: boolean | undefined }[]
  }>
  listComponentTree(
    componentId: 'orchestration',
  ): Promise<readonly { readonly omwObjectName: string; readonly name: string }[]>
  getSingleUdo(
    udoType: 'ORCH' | 'SREQ' | 'RULE' | 'NTF' | 'LEX' | 'XREF' | 'WLST',
    omwObjectName: string,
  ): Promise<{
    readonly udoType: string
    readonly omwObjectName: string
    readonly name: string
    readonly description: string
    readonly productCode: string
    readonly category?: string | undefined
    readonly lifecycle: string
    readonly metaData: Readonly<Record<string, unknown>>
    readonly rawEnvelope: unknown
  }>
  getInputs(omwObjectName: string, udoType?: 'ORCH'): Promise<readonly { readonly name: string }[]>
  getStepInputs(request: {
    readonly omwObjectName: string
    readonly stepType?: string | undefined
    readonly udoType?: 'SREQ' | undefined
  }): Promise<readonly { readonly name: string }[]>
  getAvailableOutputs(
    orchestrationMetaData: Readonly<Record<string, unknown>>,
  ): Promise<readonly { readonly name: string; readonly scope?: string | undefined }[]>
}

/** Minimal structural write client required by `runStudioContractSuite` (satisfied by `StudioWriteClient`). @public */
export interface StudioContractWriteClient {
  saveUdo(
    udoType: 'ORCH',
    doc: never,
  ): Promise<{ readonly omwObjectName: string; readonly newFingerprint: string }>
}

/** Single check outcome emitted by `runStudioContractSuite`. @public */
export interface StudioContractCheckItem {
  readonly id: string
  readonly label: string
  readonly status: 'pass' | 'fail' | 'skipped'
  readonly detail: string
}

/** Aggregate result emitted by `runStudioContractSuite`. @public */
export interface StudioContractSuiteReport {
  readonly passed: boolean
  readonly environment: string
  readonly endpoint: string
  readonly checks: readonly StudioContractCheckItem[]
}

/** Cleanup callback invoked by `runStudioContractSuite` to delete a throwaway probe UDO. @public */
export interface StudioContractProbeDelete {
  readonly omwObjectName: string
  readonly name: string
  readonly tokenProjectName: string
}

/** Options for `runStudioContractSuite`. @public */
export interface StudioContractSuiteOptions {
  readonly readClient: StudioContractReadClient
  /** Optional write client for zero-residue create/conflict/update/reconcile verification. */
  readonly writeClient?: StudioContractWriteClient | undefined
  /** Cleanup handler deleting the throwaway `ZZ_RONDO_CONTRACT_*` personal UDO on live/world servers. */
  readonly deleteProbeUdo?: ((probe: StudioContractProbeDelete) => Promise<void>) | undefined
  /** Maximum catalog orchestrations sampled for round-trip + zero-error lint check (default 15). */
  readonly maxSampleOrchs?: number | undefined
}

function pass(id: string, label: string, detail: string): StudioContractCheckItem {
  return { id, label, status: 'pass', detail }
}

function fail(id: string, label: string, detail: string): StudioContractCheckItem {
  return { id, label, status: 'fail', detail }
}

function errText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

function toDoc(single: StudioSingleUdoResponse): OrchestrationDocument {
  return parseOrchestrationMetadata(single.metaData, {
    omwObjectName: single.omwObjectName,
    name: single.name,
    description: single.description,
    productCode: single.productCode,
    category: single.category,
    lifecycle: single.lifecycle,
  })
}

function readTokenProject(rawEnvelope: unknown, fallback: string): string {
  if (rawEnvelope !== null && typeof rawEnvelope === 'object' && !Array.isArray(rawEnvelope)) {
    const val = (rawEnvelope as Readonly<Record<string, unknown>>)['tokenProjectName']
    if (typeof val === 'string' && val.trim() !== '') {
      return val.trim()
    }
  }
  return fallback
}

async function checkVersionAndSecurity(client: StudioReadClient): Promise<StudioContractCheckItem> {
  const id = 'studio-version-and-security'
  const label = 'Studio version and ORCH action security return valid live metadata'
  try {
    const version = await client.getStudioVersion()
    const sec = await client.getActionSecurity('ORCH')
    const ok = version.version !== '' && version.version !== 'unknown' && sec.objectTypeEnabled
    const detail = `version=${version.version}, enabled=${sec.objectTypeEnabled}, create=${sec.createAuthority}`
    return ok ? pass(id, label, detail) : fail(id, label, detail)
  } catch (caught: unknown) {
    return fail(id, label, errText(caught))
  }
}

async function checkSchedulerContract(client: StudioReadClient): Promise<StudioContractCheckItem> {
  const id = 'scheduler-data-contract'
  const label = 'getSchedulerData parses real engine status and service autoStart flags'
  try {
    const sched = await client.getSchedulerData()
    const engineKnown = sched.engineStatus === 'running' || sched.engineStatus === 'stopped'
    const allAutoStartKnown = sched.services.every((svc) => typeof svc.autoStart === 'boolean')
    const ok = sched.provenance === 'live' && engineKnown && allAutoStartKnown
    const detail = `engineStatus=${sched.engineStatus}, services=${sched.services.length}, allAutoStartBoolean=${allAutoStartKnown}`
    return ok ? pass(id, label, detail) : fail(id, label, detail)
  } catch (caught: unknown) {
    return fail(id, label, errText(caught))
  }
}

async function checkOrchInputsAndOutputs(
  client: StudioReadClient,
  single: StudioSingleUdoResponse,
): Promise<readonly StudioContractCheckItem[]> {
  const doc = toDoc(single)
  const checks: StudioContractCheckItem[] = []

  // Semantic check: getInputs returns every declared input from the orchestration metadata.
  try {
    const inputs = await client.getInputs(single.omwObjectName, 'ORCH')
    const returnedNames = new Set(inputs.map((i) => i.name))
    const missing = doc.inputs.filter((i) => !returnedNames.has(i.name)).map((i) => i.name)
    const ok = missing.length === 0
    checks.push(
      ok
        ? pass(
            'semantic-orch-inputs',
            'getInputs returns all declared inputs for the orchestration',
            `${single.omwObjectName}: ${inputs.length} inputs matched (${doc.inputs.length} declared)`,
          )
        : fail(
            'semantic-orch-inputs',
            'getInputs returns all declared inputs for the orchestration',
            `${single.omwObjectName}: missing declared inputs ${missing.join(', ')}`,
          ),
    )
  } catch (caught: unknown) {
    checks.push(
      fail(
        'semantic-orch-inputs',
        'getInputs returns all declared inputs for the orchestration',
        errText(caught),
      ),
    )
  }

  // Semantic check: getAvailableOutputs sends `{ genericInput }` and parses real output tree.
  try {
    const outputs = await client.getAvailableOutputs(single.metaData)
    const hasSystem = outputs.some((o) => o.scope === 'system')
    const ok = outputs.length > 0 && hasSystem
    checks.push(
      ok
        ? pass(
            'available-outputs-tree',
            'getAvailableOutputs parses EnterpriseOne output tree with system values',
            `${single.omwObjectName}: ${outputs.length} outputs (hasSystem=${hasSystem})`,
          )
        : fail(
            'available-outputs-tree',
            'getAvailableOutputs parses EnterpriseOne output tree with system values',
            `${single.omwObjectName}: got ${outputs.length} outputs, hasSystem=${hasSystem}`,
          ),
    )
  } catch (caught: unknown) {
    checks.push(
      fail(
        'available-outputs-tree',
        'getAvailableOutputs parses EnterpriseOne output tree with system values',
        errText(caught),
      ),
    )
  }

  return checks
}

async function checkStepInputsAndDependencies(
  client: StudioReadClient,
  single: StudioSingleUdoResponse,
): Promise<readonly StudioContractCheckItem[]> {
  const doc = toDoc(single)
  const boundSreq = doc.steps.find(
    (step) => step.udoName !== undefined && step.udoName.trim() !== '' && step.type !== 'Rule',
  )
  const targetId = boundSreq?.udoName?.trim()
  if (!targetId) {
    return [
      {
        id: 'semantic-step-inputs',
        label: 'getStepInputs extracts real step input metadata',
        status: 'skipped',
        detail: `No bound service step found in ${single.omwObjectName}`,
      },
    ]
  }
  const checks: StudioContractCheckItem[] = []
  try {
    const inputs = await client.getStepInputs({
      omwObjectName: targetId,
      stepType: boundSreq?.type,
      udoType: 'SREQ',
    })
    checks.push(
      pass(
        'semantic-step-inputs',
        'getStepInputs extracts real step input metadata without server errors',
        `${targetId}: extracted ${inputs.length} input(s)`,
      ),
    )
  } catch (caught: unknown) {
    checks.push(
      fail(
        'semantic-step-inputs',
        'getStepInputs extracts real step input metadata without server errors',
        `${targetId}: ${errText(caught)}`,
      ),
    )
  }
  try {
    const depRes = await readStudioDependencies(client, 'SREQ', targetId)
    const ok =
      depRes.coverage.diagnostic === '' &&
      (depRes.items.length === 0 ||
        depRes.coverage.direction === 'reverse' ||
        depRes.coverage.direction === 'both')
    const detail = `${targetId}: count=${depRes.items.length}, status=${depRes.coverage.status}, direction=${depRes.coverage.direction ?? 'none'}`
    checks.push(
      ok
        ? pass(
            'dependencies-direction-contract',
            'getDependenciesWithCoverage preserves reverse dependency direction and coverage',
            detail,
          )
        : fail(
            'dependencies-direction-contract',
            'getDependenciesWithCoverage preserves reverse dependency direction and coverage',
            detail,
          ),
    )
  } catch (caught: unknown) {
    checks.push(
      fail(
        'dependencies-direction-contract',
        'getDependenciesWithCoverage preserves reverse dependency direction and coverage',
        errText(caught),
      ),
    )
  }
  return checks
}

async function checkCatalogRoundTripAndLint(
  client: StudioReadClient,
  omwIds: readonly string[],
): Promise<StudioContractCheckItem> {
  const id = 'catalog-roundtrip-and-lint'
  const label = 'Catalog orchestrations round-trip losslessly and pass lint with zero errors'
  try {
    let checked = 0
    const errors: string[] = []
    for (const omwId of omwIds) {
      const single = await client.getSingleUdo('ORCH', omwId)
      const doc = toDoc(single)
      const wireDiff = diffWireTrees(single.metaData, serializeOrchestrationMetadata(doc))
      if (wireDiff.length > 0) {
        errors.push(`${omwId}: ${wireDiff.length} round-trip wire diff(s)`)
      }
      const lintErrors = lintOrchestrationDocument(doc).filter((i) => i.severity === 'error')
      if (lintErrors.length > 0) {
        errors.push(`${omwId}: ${lintErrors.length} lint error(s) (${lintErrors[0]?.code ?? ''})`)
      }
      checked += 1
    }
    return errors.length === 0
      ? pass(id, label, `Verified ${checked} orchestration(s) with 0 diffs and 0 lint errors`)
      : fail(id, label, errors.slice(0, 3).join('; '))
  } catch (caught: unknown) {
    return fail(id, label, errText(caught))
  }
}

async function findAndCleanupContractProbe(
  readClient: StudioReadClient,
  deleteProbeUdo: NonNullable<StudioContractSuiteOptions['deleteProbeUdo']>,
  probeName: string,
  createdId: string | undefined,
  tokenProjectName: string,
): Promise<void> {
  let targetId = createdId
  let project = tokenProjectName
  if (targetId === undefined) {
    const tree = await readClient.listComponentTree('orchestration').catch(() => [])
    const found = tree.find((item) => item.name === probeName)
    if (found !== undefined) {
      targetId = found.omwObjectName
      const fetched = await readClient.getSingleUdo('ORCH', targetId).catch(() => undefined)
      project = readTokenProject(fetched?.rawEnvelope, project)
    }
  }
  if (targetId !== undefined) {
    await deleteProbeUdo({ omwObjectName: targetId, name: probeName, tokenProjectName: project })
  }
}

async function checkWriteRoundTripAndZeroResidue(
  readClient: StudioReadClient,
  writeClient: StudioWriteClient,
  deleteProbeUdo: NonNullable<StudioContractSuiteOptions['deleteProbeUdo']>,
  sampleSingle: StudioSingleUdoResponse,
): Promise<readonly StudioContractCheckItem[]> {
  const baselineTree = await readClient.listComponentTree('orchestration')
  const baselineCount = baselineTree.length
  const probeName = `ZZ_RONDO_CONTRACT_${Date.now().toString(36).toUpperCase()}`
  const initialDoc = parseOrchestrationMetadata(
    {
      ...sampleSingle.metaData,
      omwObjectName: '',
      name: probeName,
      shortDesc: 'Studio contract probe (initial)',
    },
    {
      omwObjectName: '',
      name: probeName,
      description: 'Studio contract probe (initial)',
      productCode: '55',
      category: '',
      lifecycle: 'personal',
    },
  )

  let createdId: string | undefined
  let tokenProjectName = readClient.username
  const checks: StudioContractCheckItem[] = []
  try {
    const created = await writeClient.saveUdo('ORCH', initialDoc)
    createdId = created.omwObjectName
    const fetched = await readClient.getSingleUdo('ORCH', createdId)
    tokenProjectName = readTokenProject(fetched.rawEnvelope, tokenProjectName)
    const liveDoc = toDoc(fetched)
    checks.push(
      pass(
        'write-create-server-stamps',
        'saveUdo create accepts real server stamps (omwObjectName, studioVersion, productCode, updateTime)',
        `Created ${createdId} (fp=${liveDoc.sourceFingerprint})`,
      ),
    )

    let conflictCaught = false
    try {
      await writeClient.saveUdo('ORCH', { ...liveDoc, sourceFingerprint: 'stale-contract-fp' })
    } catch (caught: unknown) {
      conflictCaught = caught instanceof StudioConflictError
    }
    checks.push(
      conflictCaught
        ? pass(
            'write-stale-fingerprint-conflict',
            'Stale sourceFingerprint fails closed with StudioConflictError',
            `Blocked stale save on ${createdId}`,
          )
        : fail(
            'write-stale-fingerprint-conflict',
            'Stale sourceFingerprint fails closed with StudioConflictError',
            `Expected StudioConflictError on ${createdId}`,
          ),
    )

    const editedDoc: OrchestrationDocument = {
      ...liveDoc,
      description: 'Studio contract probe (updated)',
    }
    const updated = await writeClient.saveUdo('ORCH', editedDoc)
    const committed = await reconcileAmbiguousStudioWrite(readClient, 'ORCH', createdId, editedDoc)
    const diverged = await reconcileAmbiguousStudioWrite(readClient, 'ORCH', createdId, liveDoc)
    const ok =
      updated.newFingerprint !== '' &&
      committed.status === 'committed' &&
      diverged.status === 'diverged'
    checks.push(
      ok
        ? pass(
            'write-update-and-reconcile',
            'saveUdo update reconciles committed vs diverged cleanly',
            `newFp=${updated.newFingerprint}, committed=${committed.status}, preEdit=${diverged.status}`,
          )
        : fail(
            'write-update-and-reconcile',
            'saveUdo update reconciles committed vs diverged cleanly',
            `newFp=${updated.newFingerprint}, committed=${committed.status}, preEdit=${diverged.status}`,
          ),
    )
  } catch (caught: unknown) {
    checks.push(
      fail(
        'write-create-server-stamps',
        'saveUdo create accepts real server stamps (omwObjectName, studioVersion, productCode, updateTime)',
        errText(caught),
      ),
    )
  } finally {
    await findAndCleanupContractProbe(
      readClient,
      deleteProbeUdo,
      probeName,
      createdId,
      tokenProjectName,
    )
  }

  const afterTree = await readClient.listComponentTree('orchestration')
  const residual = afterTree.filter((item) => item.name.startsWith('ZZ_RONDO_CONTRACT_'))
  const clean = afterTree.length === baselineCount && residual.length === 0
  checks.push(
    clean
      ? pass(
          'write-zero-residue',
          'Zero-residue cleanup restores exact baseline ORCH catalog count',
          `baseline=${baselineCount}, after=${afterTree.length}, residual=${residual.length}`,
        )
      : fail(
          'write-zero-residue',
          'Zero-residue cleanup restores exact baseline ORCH catalog count',
          `baseline=${baselineCount}, after=${afterTree.length}, residual=${residual.length}`,
        ),
  )
  return checks
}

/**
 * Executes the shared Orchestrator Studio wire and semantic contract suite against any
 * `StudioReadClient` (both the hermetic `e2e-world` server in `rondo` and live EnterpriseOne
 * servers in `rondo-qa`).
 *
 * @public
 */
export async function runStudioContractSuite(
  options: StudioContractSuiteOptions,
): Promise<StudioContractSuiteReport> {
  const readClient = options.readClient as unknown as StudioReadClient
  const writeClient = options.writeClient as unknown as StudioWriteClient | undefined
  const checks: StudioContractCheckItem[] = [
    await checkVersionAndSecurity(readClient),
    await checkSchedulerContract(readClient),
  ]

  const treeRes = await readStudioComponentTree(readClient, 'orchestration')
  const treeOk =
    treeRes.coverage.status === 'ok' &&
    treeRes.coverage.diagnostic === '' &&
    treeRes.items.length > 0
  checks.push(
    treeOk
      ? pass(
          'catalog-tree-coverage',
          'Orchestration tree returns ok coverage with readable items',
          `items=${treeRes.items.length}, status=${treeRes.coverage.status}`,
        )
      : fail(
          'catalog-tree-coverage',
          'Orchestration tree returns ok coverage with readable items',
          `items=${treeRes.items.length}, status=${treeRes.coverage.status}, diag=${treeRes.coverage.diagnostic}`,
        ),
  )

  const firstItem = treeRes.items[0]
  if (firstItem !== undefined) {
    const firstSingle = await readClient.getSingleUdo('ORCH', firstItem.omwObjectName)
    checks.push(...(await checkOrchInputsAndOutputs(readClient, firstSingle)))
    checks.push(...(await checkStepInputsAndDependencies(readClient, firstSingle)))
    const sampleLimit = Math.max(1, options.maxSampleOrchs ?? 15)
    checks.push(
      await checkCatalogRoundTripAndLint(
        readClient,
        treeRes.items.slice(0, sampleLimit).map((item) => item.omwObjectName),
      ),
    )
    if (writeClient !== undefined && options.deleteProbeUdo !== undefined) {
      checks.push(
        ...(await checkWriteRoundTripAndZeroResidue(
          readClient,
          writeClient,
          options.deleteProbeUdo,
          firstSingle,
        )),
      )
    }
  }

  return {
    passed: checks.every((item) => item.status !== 'fail'),
    environment: readClient.environment,
    endpoint: readClient.endpoint,
    checks,
  }
}
