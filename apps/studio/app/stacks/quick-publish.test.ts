import { describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  buildSessionExecutionEnvelope,
  createStackMutationJournalStore,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'
import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'

import { buildStudioQuickPublishOptions, type StudioQuickPublishForm } from './quick-publish.ts'

const SPEC: StackSpec = {
  version: 1,
  meta: { id: 'quick-publish-stack', title: 'Quick Publish Stack' },
  initialCard: 'main',
  initialState: {},
  orchestrations: {},
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

type RequiredStudioQuickPublishFields = {
  [K in keyof StudioQuickPublishForm]-?: undefined extends StudioQuickPublishForm[K] ? never : K
}[keyof StudioQuickPublishForm]

const reviewedEnvelopeIsRequired: RequiredStudioQuickPublishFields = 'reviewedEnvelope'

function createForm(): StudioQuickPublishForm {
  const e1: EnterpriseOne = {
    user: { userId: 'DEV_BA', environment: 'JDV920' },
    client: createFakeOrchestrationClient(() => ({})).client,
  }
  const env = createMemoryStackRuntimeEnv('quick-publish-test', { effectMode: 'live' })
  return {
    spec: SPEC,
    enterpriseOne: e1,
    targetEnv: 'JDV920',
    publishStatus: 'published',
    category: 'Operations',
    role: '*ALL',
    version: '1.0.0',
    notes: '',
    orchName: 'E1STACKS_ORCH_PUBLISH',
    signingKeyId: '',
    signingPrivateKeyHex: '',
    reviewedLiveText: null,
    reviewedEnvelope: buildSessionExecutionEnvelope({
      spec: SPEC,
      enterpriseOne: e1,
      environment: 'JDV920',
    }),
    journalStore: createStackMutationJournalStore(env),
    admit: () => true,
  }
}

describe('Studio Quick Publish form', () => {
  it('requires the reviewed execution envelope on the form type', () => {
    expect(reviewedEnvelopeIsRequired).toBe('reviewedEnvelope')
  })

  it('refuses to build publish options without a reviewed envelope instead of taking one from the spec', () => {
    const { reviewedEnvelope: _omitted, ...withoutEnvelope } = createForm()
    expect(() => buildStudioQuickPublishOptions(withoutEnvelope as StudioQuickPublishForm)).toThrow(
      /requires a reviewed execution envelope/i,
    )
  })

  it('uses the reviewed envelope as the expected envelope even after the spec changed', () => {
    const form = createForm()
    const options = buildStudioQuickPublishOptions({
      ...form,
      spec: { ...SPEC, meta: { ...SPEC.meta, id: 'quick-publish-stack-changed' } },
    })
    expect(options.expectedEnvelope).toBe(form.reviewedEnvelope)
    expect(options.currentEnvelope?.specId).toBe('quick-publish-stack-changed')
  })
})
