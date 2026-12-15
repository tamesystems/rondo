import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  DEFAULT_STACK_CATALOG_CONFIG,
  hasLintErrors,
  isDeviceEligibleForRollout,
  lintStackSpec,
  loadJdeStackCatalog,
  loadJdeStackSpecForCatalogEntry,
  resolveHostTrustPolicy,
  resolveStackTargets,
  type StackCatalogConfig,
  type StackSpec,
  type VerifyStackEnvelopeOptions,
} from '@tamesystems/rondo-stacks/core'

import type { AndroidManagedConfig } from './config/mdm-config.ts'
import {
  missingAndroidTrustManifestMessage,
  resolveAndroidTrustConfiguration,
} from './config/trust-config.ts'

export interface AndroidCatalogResult {
  readonly stacks: readonly StackSpec[]
  readonly skippedCount: number
  readonly source: 'jde' | 'demo'
  readonly warning?: string | undefined
}

/** Filters any catalog to Android-compatible Stacks that pass preflight checks and canary rollout policy. */
export function filterAndroidCatalogStacks(
  specs: readonly StackSpec[],
  options?: {
    readonly deviceId?: string | undefined
    readonly environment?: string | undefined
  },
): {
  readonly eligible: readonly StackSpec[]
  readonly skippedCount: number
} {
  const eligible: StackSpec[] = []
  let skippedCount = 0
  for (const spec of specs) {
    const targets = resolveStackTargets(spec)
    if (!targets.includes('android') || hasLintErrors(lintStackSpec(spec))) {
      skippedCount += 1
      continue
    }
    if (
      spec.meta.rollout !== undefined &&
      options?.deviceId !== undefined &&
      options.deviceId.trim() !== '' &&
      !isDeviceEligibleForRollout(
        options.deviceId,
        spec.meta.id,
        spec.meta.rollout,
        options.environment,
      )
    ) {
      skippedCount += 1
      continue
    }
    eligible.push(spec)
  }
  return { eligible, skippedCount }
}

function buildDemoTransferForm(): StackSpec['cards'][number]['blocks'][number] {
  return {
    kind: 'form',
    id: 'transfer-form',
    fields: [
      {
        id: 'f-scan',
        kind: 'scan',
        label: 'Scan Barcode',
        stateKey: 'scanInput',
        placeholder: 'Scan LOC-* or Item',
        clearOnScan: true,
        scanRules: [
          {
            id: 'r-loc',
            label: 'Location',
            tone: 'info',
            prefix: 'LOC-',
            stripPrefix: true,
            targetStateKey: 'toLocation',
          },
          {
            id: 'r-item',
            label: 'Item',
            tone: 'success',
            pattern: '^.+$',
            targetStateKey: 'itemNumber',
          },
        ],
        onScan: [
          {
            type: 'callOrchestration',
            binding: 'lookupStock',
            inputs: {
              BranchPlant: { $state: 'branchPlant' },
              ItemNumber: { $state: 'itemNumber' },
            },
            targetStateKey: 'stockRows',
          },
        ],
      },
      {
        id: 'f-item',
        kind: 'text',
        label: 'Item Number',
        stateKey: 'itemNumber',
        required: true,
      },
      {
        id: 'f-qty',
        kind: 'quantity',
        label: 'Quantity',
        stateKey: 'quantity',
        unit: 'EA',
        min: 0,
        step: 1,
        required: true,
      },
      {
        id: 'f-to',
        kind: 'text',
        label: 'To Location',
        stateKey: 'toLocation',
        required: true,
      },
    ],
    actions: [
      {
        id: 'btn-post',
        label: 'Post Transfer',
        variant: 'primary',
        actions: [
          {
            type: 'callOrchestration',
            binding: 'postTransfer',
            confirm: true,
            inputs: {
              BranchPlant: { $state: 'branchPlant' },
              ItemNumber: { $state: 'itemNumber' },
              FromLocation: { $state: 'fromLocation' },
              ToLocation: { $state: 'toLocation' },
              Quantity: { $state: 'quantity' },
            },
          },
        ],
      },
    ],
  }
}

/** Built-in generic offline demo catalog for testing handheld ergonomics before live AIS sign-in. */
export function createDemoAndroidStacks(): readonly StackSpec[] {
  return [
    {
      version: 1,
      meta: {
        id: 'demo-handheld-transfer',
        title: 'Inventory Transfer',
        subtitle: 'Scan item, lot, or location and post a confirmed JDE transfer',
        targets: ['e1', 'android'],
      },
      orchestrations: {
        lookupStock: {
          name: 'ORCH_GET_ITEM_AVAILABILITY',
          label: 'Lookup Item Availability',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rows',
        },
        postTransfer: {
          name: 'ORCH_INVENTORY_TRANSFER',
          label: 'Post Inventory Transfer',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmTitle: 'Post inventory transfer?',
          confirmMessage: 'Move this quantity in JD Edwards EnterpriseOne?',
          confirmActionLabel: 'Post Transfer',
        },
      },
      initialState: {
        branchPlant: '30',
        scanInput: '',
        itemNumber: '',
        fromLocation: 'A01',
        toLocation: '',
        quantity: '1',
        stockRows: [
          { LOCN: 'A01', LOTN: 'L-100', PQOH: 48 },
          { LOCN: 'B04', LOTN: 'L-104', PQOH: 12 },
        ],
      },
      initialCard: 'transfer',
      cards: [
        {
          id: 'transfer',
          title: 'Transfer',
          blocks: [
            buildDemoTransferForm(),
            {
              kind: 'table',
              id: 'stock-table',
              title: 'On-Hand Locations',
              rowsPath: 'stockRows',
              mobileCardTemplate: {
                titleKey: 'LOCN',
                subtitleKey: 'LOTN',
                metricKey: 'PQOH',
              },
              columns: [
                { key: 'LOCN', label: 'Location' },
                { key: 'LOTN', label: 'Lot' },
                { key: 'PQOH', label: 'On Hand', format: 'number' },
              ],
              rowActionLabel: 'Use From Loc',
              rowActions: [{ type: 'setState', key: 'fromLocation', value: { $item: 'LOCN' } }],
            },
          ],
        },
      ],
    },
  ]
}

async function fetchCatalogSpecsFromJde(
  enterpriseOne: EnterpriseOne,
  config: StackCatalogConfig,
  verifyOptions?: VerifyStackEnvelopeOptions,
): Promise<{ readonly specs: readonly StackSpec[]; readonly warnings: readonly string[] }> {
  const specs: StackSpec[] = []
  const warnings: string[] = []
  try {
    const catalog = await loadJdeStackCatalog(
      enterpriseOne.client,
      enterpriseOne.user.userId,
      config,
      enterpriseOne.user.role,
    )
    warnings.push(...catalog.warnings)
    const effectiveVerify = resolveHostTrustPolicy(enterpriseOne.user.environment, verifyOptions)
    for (const entry of catalog.stacks) {
      try {
        specs.push(
          await loadJdeStackSpecForCatalogEntry(
            enterpriseOne.client,
            entry,
            config,
            effectiveVerify,
          ),
        )
      } catch (caught: unknown) {
        const msg = caught instanceof Error ? caught.message : String(caught)
        warnings.push(`Skipped "${entry.title}": ${msg}`)
      }
    }
  } catch (caught: unknown) {
    warnings.push(
      caught instanceof Error ? caught.message : 'Could not load the JDE Stack catalog.',
    )
  }
  return { specs, warnings }
}

function trustManifestRefusal(
  enterpriseOne: EnterpriseOne,
  verifyOptions: VerifyStackEnvelopeOptions | undefined,
): string | undefined {
  const policy = resolveHostTrustPolicy(enterpriseOne.user.environment, verifyOptions)
  if (policy.requireSignature !== true) {
    return undefined
  }
  return Object.keys(policy.publicKeys ?? {}).length === 0
    ? missingAndroidTrustManifestMessage(enterpriseOne.user.environment)
    : undefined
}

/**
 * Loads Mode A Stacks from JD Edwards Media Objects (`F00165`) and keeps Android-compatible apps.
 * Never substitutes demo stacks: an empty or failed catalog yields zero apps on a live connection.
 */
export async function loadAndroidJdeCatalog(
  enterpriseOne: EnterpriseOne,
  options?: {
    readonly config?: StackCatalogConfig | undefined
    readonly deviceId?: string | undefined
    readonly verifyOptions?: VerifyStackEnvelopeOptions | undefined
  },
): Promise<AndroidCatalogResult> {
  const config = options?.config ?? DEFAULT_STACK_CATALOG_CONFIG
  const refusal = trustManifestRefusal(enterpriseOne, options?.verifyOptions)
  if (refusal !== undefined) {
    return { stacks: [], skippedCount: 0, source: 'jde', warning: refusal }
  }
  const { specs: loadedSpecs, warnings } = await fetchCatalogSpecsFromJde(
    enterpriseOne,
    config,
    options?.verifyOptions,
  )
  const { eligible, skippedCount } = filterAndroidCatalogStacks(loadedSpecs, {
    deviceId: options?.deviceId,
    environment: enterpriseOne.user.environment,
  })
  const warning = warnings.length > 0 ? warnings.join(' ') : undefined
  return {
    stacks: eligible,
    skippedCount,
    source: 'jde',
    ...(warning !== undefined ? { warning } : {}),
  }
}

export type AndroidCatalogTrustLoad =
  | { readonly status: 'refused'; readonly error: string }
  | {
      readonly status: 'loaded'
      readonly result: AndroidCatalogResult
      readonly verifyOptions?: VerifyStackEnvelopeOptions | undefined
    }

/**
 * Builds the Android trust policy from the managed/app configuration and loads the JDE catalog
 * with those exact verification options; production refusal happens before any catalog request.
 */
export async function loadAndroidJdeCatalogWithTrust(
  enterpriseOne: EnterpriseOne,
  options?: {
    readonly config?: StackCatalogConfig | undefined
    readonly deviceId?: string | undefined
    readonly manifest?: AndroidManagedConfig['trustManifest'] | undefined
    readonly manifestError?: string | undefined
  },
): Promise<AndroidCatalogTrustLoad> {
  const resolvedTrust = resolveAndroidTrustConfiguration({
    ...(options?.manifest !== undefined ? { manifest: options.manifest } : {}),
    ...(options?.manifestError !== undefined ? { manifestError: options.manifestError } : {}),
    environment: enterpriseOne.user.environment,
  })
  if (resolvedTrust.error !== undefined) {
    return { status: 'refused', error: resolvedTrust.error }
  }
  const result = await loadAndroidJdeCatalog(enterpriseOne, {
    config: options?.config,
    deviceId: options?.deviceId,
    ...(resolvedTrust.verifyOptions !== undefined
      ? { verifyOptions: resolvedTrust.verifyOptions }
      : {}),
  })
  return {
    status: 'loaded',
    result,
    ...(resolvedTrust.verifyOptions !== undefined
      ? { verifyOptions: resolvedTrust.verifyOptions }
      : {}),
  }
}

/** Offline demo EnterpriseOne double for practicing handheld workflows without an AIS server. */
export function createDemoAndroidEnterpriseOne(): EnterpriseOne {
  return {
    user: { userId: 'DEMO_OP', userName: 'Warehouse Operator', environment: 'DEMO' },
    client: {
      invoke: async (orchestration) => {
        if (orchestration === 'ORCH_GET_ITEM_AVAILABILITY') {
          return {
            rows: [
              { LOCN: 'A01', LOTN: 'L-100', PQOH: 48 },
              { LOCN: 'B04', LOTN: 'L-104', PQOH: 12 },
            ],
          }
        }
        return { jde__status: 'SUCCESS', jde__simpleMessage: `${orchestration} confirmed (Demo).` }
      },
    },
  }
}
