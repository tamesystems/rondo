import { TEMPLATE_TOKEN_RE } from './binding-refs.ts'

// GC-14.3 (SOL-15): Local-first handheld sync operation DAG, process-wide single-flight 444 auth
// coordinator, and honest raw TCP :9100 Zebra thermal printer delivery verdict classification.

export type AuthCoordinatorPhase = 'session-ready' | 'auth-paused' | 'reauthenticating'

export interface QueuedOperationDescriptor {
  readonly id: string
  /** True ONLY when proven not-sent before the 444 interruption; uncertain ops require reconcile. */
  readonly dispatch: 'not-sent' | 'sent' | 'uncertain'
}

export interface AuthResumePlan {
  readonly autoResumeIds: readonly string[]
  readonly reconcileRequiredIds: readonly string[]
}

export interface SingleFlightAuthCoordinator {
  readonly phase: () => AuthCoordinatorPhase
  readonly reauthInvocations: () => number
  readonly handleHttp444: (authenticate: () => Promise<boolean>) => Promise<boolean>
  readonly planPostReauthRecovery: (
    pendingOps: readonly QueuedOperationDescriptor[],
  ) => AuthResumePlan
}

/**
 * Process-wide single-flight HTTP `444` auth coordinator. Deduplicates concurrent `444` errors
 * into ONE interactive sign-in flight and ensures ONLY proven `not-sent` operations auto-resume
 * while `sent`/`uncertain` operations route strictly to operator reconciliation.
 */
export function createSingleFlightAuthCoordinator(): SingleFlightAuthCoordinator {
  let currentPhase: AuthCoordinatorPhase = 'session-ready'
  let inFlight: Promise<boolean> | undefined
  let count = 0

  return {
    phase: () => currentPhase,
    reauthInvocations: () => count,
    async handleHttp444(authenticate) {
      if (inFlight !== undefined) {
        return inFlight
      }
      currentPhase = 'reauthenticating'
      count += 1
      inFlight = (async () => {
        try {
          const ok = await authenticate()
          currentPhase = ok ? 'session-ready' : 'auth-paused'
          return ok
        } catch {
          currentPhase = 'auth-paused'
          return false
        } finally {
          inFlight = undefined
        }
      })()
      return inFlight
    },
    planPostReauthRecovery(pendingOps) {
      if (currentPhase !== 'session-ready') {
        return { autoResumeIds: [], reconcileRequiredIds: pendingOps.map((o) => o.id) }
      }
      const autoResumeIds: string[] = []
      const reconcileRequiredIds: string[] = []
      for (const op of pendingOps) {
        if (op.dispatch === 'not-sent') {
          autoResumeIds.push(op.id)
        } else {
          reconcileRequiredIds.push(op.id)
        }
      }
      return { autoResumeIds, reconcileRequiredIds }
    },
  }
}

export interface PhotoOutboxDagNode {
  readonly opId: string
  readonly kind: 'parent-mutation' | 'photo-upload'
  readonly dependsOnOpId?: string | undefined
  readonly blobSha256?: string | undefined
  /** Symbolic MO key template (e.g. `GT4312|{{parent.moKey}}`) resolved from confirmed parent receipt. */
  readonly moKeyTemplate?: string | undefined
  readonly status: 'queued' | 'confirmed' | 'uncertain' | 'failed'
  readonly receipt?: Readonly<Record<string, string>> | undefined
}

export interface PhotoOutboxDagDrainResult {
  readonly drainedCount: number
  readonly skippedBusy: boolean
  readonly confirmedOpIds: readonly string[]
  readonly blockedOpIds: readonly string[]
}

export interface PhotoOutboxDag {
  readonly enqueueParent: (opId: string) => void
  readonly enqueueDeferredPhoto: (options: {
    readonly opId: string
    readonly dependsOnOpId: string
    readonly blobSha256: string
    readonly moKeyTemplate: string
  }) => void
  readonly nodes: () => readonly PhotoOutboxDagNode[]
  /** Returns true ONLY when every DAG operation referencing `blobSha256` has a confirmed receipt. */
  readonly canGarbageCollectBlob: (blobSha256: string) => boolean
  readonly drain: (executors: {
    readonly runParent: (opId: string) => Promise<Readonly<Record<string, string>>>
    readonly verifyBlobSha256: (blobSha256: string) => Promise<boolean>
    readonly uploadPhoto: (input: {
      readonly opId: string
      readonly resolvedMoKey: string
      readonly blobSha256: string
    }) => Promise<Readonly<Record<string, string>>>
  }) => Promise<PhotoOutboxDagDrainResult>
}

function resolveSymbolicMoKey(
  template: string,
  parentReceipt: Readonly<Record<string, string>>,
): string | undefined {
  let unresolved = false
  const resolved = template.replaceAll(TEMPLATE_TOKEN_RE, (_match, token: string) => {
    if (!token.startsWith('parent.')) {
      unresolved = true
      return ''
    }
    const key = token.slice('parent.'.length)
    const val = parentReceipt[key]
    if (val === undefined || val.trim() === '') {
      unresolved = true
      return ''
    }
    return val.trim()
  })
  return unresolved ? undefined : resolved
}

/**
 * Local-first content-addressed operation DAG for deferred handheld `F00165` photo uploads:
 * enforces parent-before-child ordering, symbolic `moKey` resolution from parent receipts,
 * raw-byte SHA-256 verification before upload, retained receipts before blob GC, and a drain lock.
 */
export function createPhotoOutboxDag(): PhotoOutboxDag {
  const ops = new Map<string, PhotoOutboxDagNode>()
  let draining = false

  return {
    enqueueParent(opId) {
      ops.set(opId, { opId, kind: 'parent-mutation', status: 'queued' })
    },
    enqueueDeferredPhoto({ opId, dependsOnOpId, blobSha256, moKeyTemplate }) {
      ops.set(opId, {
        opId,
        kind: 'photo-upload',
        dependsOnOpId,
        blobSha256: blobSha256.trim().toLowerCase(),
        moKeyTemplate,
        status: 'queued',
      })
    },
    nodes: () => [...ops.values()],
    canGarbageCollectBlob(blobSha256) {
      const target = blobSha256.trim().toLowerCase()
      const refs = [...ops.values()].filter((n) => n.blobSha256 === target)
      return (
        refs.length > 0 && refs.every((n) => n.status === 'confirmed' && n.receipt !== undefined)
      )
    },
    async drain(executors) {
      if (draining) {
        return { drainedCount: 0, skippedBusy: true, confirmedOpIds: [], blockedOpIds: [] }
      }
      draining = true
      const confirmedOpIds: string[] = []
      const blockedOpIds: string[] = []
      try {
        await drainParentNodes(ops, executors.runParent, confirmedOpIds, blockedOpIds)
        await drainPhotoNodes(ops, executors, confirmedOpIds, blockedOpIds)
        return {
          drainedCount: confirmedOpIds.length,
          skippedBusy: false,
          confirmedOpIds,
          blockedOpIds,
        }
      } finally {
        draining = false
      }
    },
  }
}

async function drainParentNodes(
  ops: Map<string, PhotoOutboxDagNode>,
  runParent: (opId: string) => Promise<Readonly<Record<string, string>>>,
  confirmedOpIds: string[],
  blockedOpIds: string[],
): Promise<void> {
  for (const node of ops.values()) {
    if (node.kind !== 'parent-mutation' || node.status !== 'queued') {
      continue
    }
    try {
      const receipt = await runParent(node.opId)
      ops.set(node.opId, { ...node, status: 'confirmed', receipt })
      confirmedOpIds.push(node.opId)
    } catch {
      ops.set(node.opId, { ...node, status: 'uncertain' })
      blockedOpIds.push(node.opId)
    }
  }
}

async function drainSinglePhotoNode(
  ops: Map<string, PhotoOutboxDagNode>,
  node: PhotoOutboxDagNode,
  executors: {
    readonly verifyBlobSha256: (blobSha256: string) => Promise<boolean>
    readonly uploadPhoto: (input: {
      readonly opId: string
      readonly resolvedMoKey: string
      readonly blobSha256: string
    }) => Promise<Readonly<Record<string, string>>>
  },
  confirmedOpIds: string[],
  blockedOpIds: string[],
): Promise<void> {
  const parent = node.dependsOnOpId ? ops.get(node.dependsOnOpId) : undefined
  if (parent === undefined || parent.status !== 'confirmed' || parent.receipt === undefined) {
    blockedOpIds.push(node.opId)
    return
  }
  const resolvedMoKey = resolveSymbolicMoKey(node.moKeyTemplate ?? '', parent.receipt)
  const blobOk =
    node.blobSha256 !== undefined ? await executors.verifyBlobSha256(node.blobSha256) : false
  if (resolvedMoKey === undefined || !blobOk || node.blobSha256 === undefined) {
    ops.set(node.opId, { ...node, status: 'failed' })
    blockedOpIds.push(node.opId)
    return
  }
  try {
    const receipt = await executors.uploadPhoto({
      opId: node.opId,
      resolvedMoKey,
      blobSha256: node.blobSha256,
    })
    ops.set(node.opId, { ...node, status: 'confirmed', receipt })
    confirmedOpIds.push(node.opId)
  } catch {
    ops.set(node.opId, { ...node, status: 'uncertain' })
    blockedOpIds.push(node.opId)
  }
}

async function drainPhotoNodes(
  ops: Map<string, PhotoOutboxDagNode>,
  executors: {
    readonly verifyBlobSha256: (blobSha256: string) => Promise<boolean>
    readonly uploadPhoto: (input: {
      readonly opId: string
      readonly resolvedMoKey: string
      readonly blobSha256: string
    }) => Promise<Readonly<Record<string, string>>>
  },
  confirmedOpIds: string[],
  blockedOpIds: string[],
): Promise<void> {
  for (const node of ops.values()) {
    if (node.kind === 'photo-upload' && node.status === 'queued') {
      await drainSinglePhotoNode(ops, node, executors, confirmedOpIds, blockedOpIds)
    }
  }
}

export type ThermalPrintDeliveryStatus = 'sent-unconfirmed' | 'confirmed-printed' | 'not-sent'

export interface ThermalPrintDeliveryVerdict {
  readonly status: ThermalPrintDeliveryStatus
  readonly displayLabel: string
  readonly confirmed: boolean
}

/**
 * Honest thermal printer delivery classification (GC-14.3 / SOL-15):
 * Raw TCP `:9100` (with or without pre-send `~HS` host readiness) NEVER claims `"Printed"` /
 * confirmed completion — returns `'sent-unconfirmed'` unless explicit post-print `^HV` or
 * operator barcode scan-back verification was observed.
 */
export function classifyThermalPrintDelivery(options: {
  readonly transport: 'tcp-9100' | 'bluetooth-spp'
  readonly bytesSent: boolean
  readonly preSendHsReady?: boolean | undefined
  readonly hostVerifyHvConfirmed?: boolean | undefined
  readonly barcodeScanBackConfirmed?: boolean | undefined
}): ThermalPrintDeliveryVerdict {
  if (!options.bytesSent) {
    return { status: 'not-sent', displayLabel: 'Not sent to printer', confirmed: false }
  }
  if (options.hostVerifyHvConfirmed === true || options.barcodeScanBackConfirmed === true) {
    return { status: 'confirmed-printed', displayLabel: 'Printed (verified)', confirmed: true }
  }
  return {
    status: 'sent-unconfirmed',
    displayLabel: 'Sent to printer (unconfirmed)',
    confirmed: false,
  }
}
