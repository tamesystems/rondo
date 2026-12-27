// GC-16.2 (SOL-04 / SOL-15): Fail-closed Stage 1-4 hardware durability qualification gate for
// promoting mobile `expo-sqlite` storage from `best-effort` to `strict` (M2 / DEVICE_MATRIX.md).

export type HardwareDurabilityStageId =
  | 'stage1-ci-pragma'
  | 'stage2-adb-force-stop'
  | 'stage3-dm-log-writes'
  | 'stage4-physical-battery-pull'

export const REQUIRED_HARDWARE_DURABILITY_STAGES: readonly HardwareDurabilityStageId[] =
  Object.freeze([
    'stage1-ci-pragma',
    'stage2-adb-force-stop',
    'stage3-dm-log-writes',
    'stage4-physical-battery-pull',
  ])

export interface HardwareDurabilityStageReceipt {
  readonly stage: HardwareDurabilityStageId
  readonly executed: boolean
  readonly iterations: number
  readonly lostCommittedClaims: number
  readonly quickCheckFailures: number
  readonly deviceModel: string
  readonly osVersion: string
  readonly recordedAt: string
  readonly artifactSha256: string
}

export interface HardwareDurabilityPromotionVerdict {
  readonly eligibleForStrict: boolean
  readonly durabilityTier: 'strict' | 'best-effort'
  readonly failures: readonly string[]
}

const MINIMUM_STAGE_ITERATIONS: Readonly<Record<HardwareDurabilityStageId, number>> = {
  'stage1-ci-pragma': 1,
  'stage2-adb-force-stop': 100,
  'stage3-dm-log-writes': 10,
  'stage4-physical-battery-pull': 200,
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i

function validateSingleStageReceipt(
  stage: HardwareDurabilityStageId,
  receipt: HardwareDurabilityStageReceipt | undefined,
  failures: string[],
): void {
  if (receipt === undefined) {
    failures.push(`Missing required durability qualification stage "${stage}".`)
    return
  }
  if (!receipt.executed) {
    failures.push(`Durability stage "${stage}" was not executed.`)
  }
  const minIterations = MINIMUM_STAGE_ITERATIONS[stage]
  if (!Number.isInteger(receipt.iterations) || receipt.iterations < minIterations) {
    failures.push(
      `Durability stage "${stage}" ran ${receipt.iterations} iterations; requires at least ${minIterations}.`,
    )
  }
  if (receipt.lostCommittedClaims !== 0) {
    failures.push(
      `Durability stage "${stage}" reported ${receipt.lostCommittedClaims} lost committed claim(s).`,
    )
  }
  if (receipt.quickCheckFailures !== 0) {
    failures.push(
      `Durability stage "${stage}" reported ${receipt.quickCheckFailures} SQLite PRAGMA quick_check failure(s).`,
    )
  }
  if (receipt.deviceModel.trim() === '' || receipt.osVersion.trim() === '') {
    failures.push(`Durability stage "${stage}" is missing deviceModel or osVersion provenance.`)
  }
  if (!SHA256_HEX_RE.test(receipt.artifactSha256)) {
    failures.push(`Durability stage "${stage}" is missing a valid 64-hex SHA-256 log digest.`)
  }
}

/**
 * Evaluates whether `expo-sqlite` handheld storage has met every Stage 1-4 empirical crash-trial
 * requirement needed to promote from `best-effort` to `strict`.
 */
export function evaluateHardwareDurabilityPromotion(
  receipts: readonly HardwareDurabilityStageReceipt[],
): HardwareDurabilityPromotionVerdict {
  const failures: string[] = []
  const byStage = new Map<HardwareDurabilityStageId, HardwareDurabilityStageReceipt>()

  for (const receipt of receipts) {
    if (byStage.has(receipt.stage)) {
      failures.push(`Duplicate durability receipt for stage "${receipt.stage}".`)
      continue
    }
    byStage.set(receipt.stage, receipt)
  }

  for (const stage of REQUIRED_HARDWARE_DURABILITY_STAGES) {
    validateSingleStageReceipt(stage, byStage.get(stage), failures)
  }

  const eligibleForStrict = failures.length === 0
  return {
    eligibleForStrict,
    durabilityTier: eligibleForStrict ? 'strict' : 'best-effort',
    failures,
  }
}

export interface Stage2AdbForceStopCommand {
  readonly iteration: number
  readonly launchCmd: readonly string[]
  readonly killCmd: readonly string[]
  readonly verifyCmd: readonly string[]
}

/** Generates deterministic Stage 2 `adb shell am force-stop` crash-loop commands for Android CI. */
export function buildStage2AdbForceStopPlan(options: {
  readonly packageId: string
  readonly activityName: string
  readonly iterations: number
  readonly serial?: string | undefined
}): readonly Stage2AdbForceStopCommand[] {
  if (!Number.isInteger(options.iterations) || options.iterations < 1) {
    throw new Error('iterations must be a positive integer.')
  }
  const prefix = options.serial !== undefined ? ['adb', '-s', options.serial] : ['adb']
  return Array.from({ length: options.iterations }, (_, idx) => {
    const iteration = idx + 1
    return {
      iteration,
      launchCmd: [
        ...prefix,
        'shell',
        'am',
        'start',
        '-n',
        `${options.packageId}/${options.activityName}`,
        '--es',
        'rondo_crash_trial_iter',
        String(iteration),
      ],
      killCmd: [...prefix, 'shell', 'am', 'force-stop', options.packageId],
      verifyCmd: [
        ...prefix,
        'shell',
        'run-as',
        options.packageId,
        'sqlite3',
        'files/SQLite/rondo-durable.db',
        'PRAGMA quick_check;',
      ],
    }
  })
}
