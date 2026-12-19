import type { NativeStepDiscriminator, OrchestrationStepType } from './graph-ir.ts'
import type { StudioComponentId, StudioUdoSubtype } from './udo-catalog.ts'

/** Native EnterpriseOne 9.2 orchestration step types. @public */
export type NativeWireStepType =
  | 'ServiceRequest'
  | 'Rule'
  | 'CrossReference'
  | 'WhiteList'
  | 'Orchestration'
  | 'Notification'
  | 'LogicExtension'
  | 'Pause'

/** Studio subtypes that identify concrete ServiceRequest steps. @public */
export type ServiceRequestWireSubType = Exclude<
  StudioUdoSubtype,
  'CONNECTION' | 'RULE' | 'WORKFLOW'
>

/** Wire identity, catalog binding and authoring policy for one normalized step kind. @public */
export interface StepKindSpec {
  readonly irType: Exclude<OrchestrationStepType, 'Unknown'>
  readonly wireType: NativeWireStepType
  readonly subType?: ServiceRequestWireSubType | undefined
  readonly aliases: readonly string[]
  readonly componentId: StudioComponentId | undefined
  readonly insertable: boolean
  readonly requiresResolution: boolean
}

function serviceStep(
  irType: Exclude<StepKindSpec['irType'], NativeWireStepType>,
  subType: ServiceRequestWireSubType,
  componentId: StudioComponentId,
  requiresResolution = false,
  aliases: readonly string[] = [],
): StepKindSpec {
  const wireType = 'ServiceRequest'
  return { irType, wireType, subType, aliases, componentId, insertable: true, requiresResolution }
}

function directStep(
  irType: NativeWireStepType,
  componentId: StudioComponentId | undefined,
  requiresResolution = false,
  aliases: readonly string[] = [],
): StepKindSpec {
  const insertable = irType !== 'ServiceRequest'
  return { irType, wireType: irType, aliases, componentId, insertable, requiresResolution }
}

/** EnterpriseOne 9.2.26.2 insertion order. Bare ServiceRequest is an IR placeholder only. @public */
export const STEP_KIND_TABLE: readonly StepKindSpec[] = [
  serviceStep('DataRequest', 'DATA_REQUEST', 'data_request'),
  serviceStep('FormRequest', 'FORM_REQUEST', 'form_request'),
  directStep('Rule', 'rule'),
  directStep('LogicExtension', 'logic_extension', true, ['LEX']),
  serviceStep('Custom', 'CUSTOM', 'custom_request', false, ['CustomRequest', 'CUSTOM_REQUEST']),
  serviceStep('Connector', 'CONNECTOR', 'connector'),
  directStep('Notification', 'notification'),
  serviceStep('Report', 'REPORT', 'report'),
  serviceStep('Message', 'MESSAGE', 'message'),
  serviceStep('Attachment', 'ATTACHMENTS', 'attachment_request', true),
  serviceStep('Watchlist', 'WATCHLISTS', 'watchlist_request'),
  directStep('CrossReference', 'cross_reference', false, ['XREF']),
  directStep('WhiteList', 'whitelist', false, ['WLST']),
  directStep('Orchestration', 'orchestration', true),
  directStep('Pause', undefined),
  directStep('ServiceRequest', undefined, true),
]

/** Returns the policy and wire identity for a known IR kind, or undefined for Unknown. @public */
export function getStepKindSpec(stepType: OrchestrationStepType): StepKindSpec | undefined {
  return STEP_KIND_TABLE.find((row) => row.irType === stepType)
}

function stepKey(value: string): string {
  return value.toLowerCase().replaceAll(/[\s-]/g, '')
}

const stepByKey = new Map(
  STEP_KIND_TABLE.flatMap((row) =>
    [row.irType, row.subType ?? row.wireType, ...row.aliases].map(
      (key) => [stepKey(key), row] as const,
    ),
  ),
)

/** Maps an IR step to its canonical EnterpriseOne wire discriminator. @public */
export function toNativeStepDiscriminator(
  stepType: OrchestrationStepType,
): NativeStepDiscriminator {
  const row = getStepKindSpec(stepType)
  if (!row) {
    return { type: 'Unknown' }
  }
  return row.subType ? { type: row.wireType, subType: row.subType } : { type: row.wireType }
}

/** Resolves Studio names and aliases as well as native wire discriminators. @public */
export function fromNativeStepDiscriminator(
  rawType: string,
  rawSubType?: string,
): OrchestrationStepType {
  const row = stepByKey.get(stepKey(rawType))
  if (row?.irType !== 'ServiceRequest') {
    return row?.irType ?? 'Unknown'
  }
  const service = stepByKey.get(stepKey(rawSubType ?? ''))
  return service?.subType ? service.irType : 'Unknown'
}

/** Accepts only exact native discriminators, including a concrete subtype for ServiceRequest. @public */
export function isValidNativeWireStepType(rawType: string, rawSubType?: string): boolean {
  if (rawType === 'ServiceRequest') {
    return STEP_KIND_TABLE.some((row) => row.subType !== undefined && row.subType === rawSubType)
  }
  return (rawSubType ?? '') === '' && STEP_KIND_TABLE.some((row) => row.wireType === rawType)
}
