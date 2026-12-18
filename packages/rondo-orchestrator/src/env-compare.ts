import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioReadClient } from './studio-client.ts'

export {
  compareEnvironmentClosure,
  compareUdoSnapshotPair,
  type CompareEnvironmentClosureOptions,
  type EnvClosureDiffEntry,
  type EnvCompareSource,
  type EnvComparisonReport,
  type EnvDriftHazard,
  type EnvUdoDiffStatus,
  type OmwPromotionManifest,
  type OmwPromotionObject,
  type UdoSnapshotRecord,
} from '@tamesystems/jde-orchestrator'

/**
 * Offline simulated target environment (`JPY920` or `JPD920`) with realistic baseline drift so
 * teams can preview DV ↔ PY ↔ PD promotion diffs without connecting to two live AIS servers.
 */
export function createOfflineTargetEnvClient(
  targetEnv: 'JPY920' | 'JPD920' = 'JPY920',
): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    environment: targetEnv,
    async getSingleUdo(udoType, omwObjectName) {
      // Simulate new UDOs that haven't been promoted to PY/PD yet
      if (
        omwObjectName === 'LEX_260101030' ||
        omwObjectName === 'SREQ_260101025' ||
        (targetEnv === 'JPD920' && omwObjectName === 'NTF_260101013')
      ) {
        throw Object.assign(new Error(`${omwObjectName} not found in ${targetEnv}`), {
          code: 'UDO_NOT_FOUND',
          udoType,
          omwObjectName,
        })
      }
      const orig = await base.getSingleUdo(udoType, omwObjectName)
      // Simulate realistic drift on P4113 Form Request or main Orchestration in PY/PD
      if (omwObjectName === 'SREQ_260101012' || omwObjectName === 'ORCH_260101001') {
        return {
          ...orig,
          description: `${orig.description} (${targetEnv} prior release baseline)`,
          metaData: {
            ...orig.metaData,
            description: `${orig.description} (${targetEnv} prior release baseline)`,
          },
        }
      }
      return orig
    },
  }
}
