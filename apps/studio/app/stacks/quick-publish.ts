import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  buildSessionExecutionEnvelope,
  publishJdeStackSpec,
  type PublishStackOptions,
  type PublishStackResult,
  type SessionExecutionEnvelope,
  type StackSigningConfig,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'

export type StudioPromotionEnvironment = 'JDV920' | 'JPY920' | 'JPD920'

export interface StudioQuickPublishForm {
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly targetEnv: StudioPromotionEnvironment
  readonly publishStatus: 'published' | 'draft'
  readonly category: string
  readonly role: string
  readonly version: string
  readonly notes: string
  readonly orchName: string
  readonly signingKeyId: string
  readonly signingPrivateKeyHex: string
  readonly reviewedLiveText: string | null
  readonly reviewedEnvelope?: SessionExecutionEnvelope | undefined
  readonly journalStore: NonNullable<PublishStackOptions['journalStore']>
  readonly admit: () => boolean
}

export function resolvePublishSigning(
  input: Pick<StudioQuickPublishForm, 'signingKeyId' | 'signingPrivateKeyHex'>,
): StackSigningConfig | undefined {
  const privateKeyHex = input.signingPrivateKeyHex.trim()
  const keyId = input.signingKeyId.trim()
  if (privateKeyHex === '' && keyId === '') {
    return undefined
  }
  return { privateKeyHex, keyId }
}

/** Builds the exact publish options Studio Quick Publish hands to publishJdeStackSpec. */
export function buildStudioQuickPublishOptions(input: StudioQuickPublishForm): PublishStackOptions {
  const expectedEnvelope =
    input.reviewedEnvelope ??
    buildSessionExecutionEnvelope({
      spec: input.spec,
      enterpriseOne: input.enterpriseOne,
      environment: input.targetEnv,
    })
  const currentEnvelope = buildSessionExecutionEnvelope({
    spec: input.spec,
    enterpriseOne: input.enterpriseOne,
  })
  const targetEnv = input.targetEnv
  const releaseSummary = `[${targetEnv}:${input.publishStatus.toUpperCase()}] ${input.notes.trim() || 'Published from Rondo Studio'}`
  return {
    category: input.category,
    role: input.role,
    version: input.version.trim(),
    environment: targetEnv,
    status: input.publishStatus,
    notes: releaseSummary,
    orchestrationName: input.orchName,
    signing: resolvePublishSigning(input),
    reviewedLiveText: input.reviewedLiveText,
    expectedEnvelope,
    currentEnvelope,
    journalStore: input.journalStore,
    admit: input.admit,
  }
}

/** Executes Studio Quick Publish through the shared signed catalog publisher. */
export function publishStudioQuickStack(
  input: StudioQuickPublishForm,
): Promise<PublishStackResult> {
  return publishJdeStackSpec(
    input.enterpriseOne.client,
    input.spec,
    buildStudioQuickPublishOptions(input),
  )
}
