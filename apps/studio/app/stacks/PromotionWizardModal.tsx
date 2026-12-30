import { css, type Handle, type RemixNode } from 'remix/component'

import {
  connectAisRest,
  createAisTokenAuthClient,
  GIT_PROVIDER_PRESETS,
  isOutcomeUnknownError,
  type EnterpriseOne,
  type GitProviderKind,
  type OpenGitPullRequestInput,
  type OpenGitPullRequestResult,
  type StackTrustManifest,
} from '@tamesystems/rondo-host'
import {
  buildGitStackBundle,
  buildPromotionPlan,
  buildSessionExecutionEnvelope,
  checkStackBindingDrift,
  compileStudioGitPullRequestIntent,
  DEFAULT_ENVIRONMENT_PROFILES,
  generateEd25519SigningKeyPair,
  isNonProductionJdeEnvironment,
  loadEnvironmentProfiles,
  loadJdeStackCatalog,
  loadJdeStackRevision,
  publishJdeStackSpec,
  resolveHostTrustPolicy,
  resolveStackTargets,
  resolveTargetIdentity,
  rollbackJdeStackVersion,
  runStudioDurableIntent,
  saveEnvironmentProfiles,
  studioScopeKey,
  type BindingDriftReport,
  type EnvironmentProfile,
  type EnvironmentStage,
  type PromotionPlan,
  type RolloutRingName,
  type PublishStackResult,
  type SessionExecutionEnvelope,
  type StackSigningConfig,
  type StackSpec,
  type VerifyStackEnvelopeOptions,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  card,
  Checkbox,
  color,
  Field,
  Icon,
  ModalDialog,
  muted,
  requestRender,
  SegmentedControl,
  SelectField,
  StatusBadge,
  TextField,
  TextInput,
  typeScale,
} from '@tamesystems/rondo-ui'

import {
  resolveStudioTrustPolicy,
  resolveStudioTrustVerifyOptions,
  saveSigningPublicKey,
} from './signing-pins.ts'
import { resolveStudioCatalogJournal } from './studio-catalog-journal.ts'

export interface TargetAisConnectRequest {
  readonly aisBaseUrl: string
  readonly username: string
  readonly password: string
  readonly environment: string
  readonly role: string
}

export interface TargetAisConnection {
  readonly stage: EnvironmentStage
  readonly aisBaseUrl: string
  readonly enterpriseOne: EnterpriseOne
  readonly logout?: (() => Promise<void>) | undefined
}

export interface PromotionWizardModalProps {
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly trustManifest?: StackTrustManifest | undefined
  readonly targetClientFactory?:
    | ((request: TargetAisConnectRequest) => Promise<TargetAisConnection>)
    | undefined
  readonly openPullRequest?:
    | ((input: OpenGitPullRequestInput) => Promise<OpenGitPullRequestResult>)
    | undefined
  readonly onClose: () => void
}

interface WizardStatus {
  readonly tone: 'success' | 'warning' | 'danger' | 'info'
  readonly headline: string
  readonly guidance: string
  readonly details?: string
}

interface WizardState {
  profiles: readonly EnvironmentProfile[]
  targetStage: EnvironmentStage
  version: string
  releaseNotes: string
  cncReviewed: boolean
  replaceLiveAcknowledged: boolean
  rollbackVersion: string
  rollbackReason: string
  liveVersion: string | undefined
  knownVersions: readonly string[]
  custodianKey: 'closed' | 'masked' | 'revealed'
  signingKeyId: string
  signingPrivateKeyHex: string
  generatedSigningPublicKeyHex: string
  generatedPrivateKeyVisible: boolean
  signingNotice: string
  rolloutRing: RolloutRingName
  targetUsername: string
  targetPassword: string
  targetRole: string
  targetConnection: TargetAisConnection | undefined
  deferredDisconnectConn: TargetAisConnection | undefined
  previousSpec: StackSpec | undefined
  previousSpecNote: string | undefined
  reviewedLiveText: string | null | undefined
  reviewedEnvelope: SessionExecutionEnvelope | undefined
  reviewedTargetStage: EnvironmentStage | undefined
  busy: boolean
  activeOps: number
  activeWriteOps: number
  closed: boolean
  connectGen: number
  opGen: number
  plan: PromotionPlan | undefined
  drift: readonly BindingDriftReport[] | undefined
  status: WizardStatus | undefined
  advancedOpen: boolean
  rollbackConfirmOpen: boolean
  gitOpen: boolean
  gitPrOpen: boolean
  gitProvider: GitProviderKind
  gitApiBaseUrl: string
  gitRepository: string
  gitBaseBranch: string
  gitToken: string
}

const RING_PERCENTAGES: Readonly<Record<RolloutRingName, number>> = {
  canary: 10,
  pilot: 25,
  all: 100,
}

function activeProfileOf(st: WizardState): EnvironmentProfile {
  return (
    st.profiles.find((p) => p.id === st.targetStage) ??
    st.profiles[0] ??
    (DEFAULT_ENVIRONMENT_PROFILES[0] as EnvironmentProfile)
  )
}

function setter<K extends keyof WizardState>(st: WizardState, key: K, onRender: () => void) {
  return (value: WizardState[K]): void => {
    st[key] = value
    onRender()
  }
}

function rollbackReady(st: WizardState): boolean {
  return st.rollbackVersion.trim() !== '' && st.rollbackReason.trim() !== ''
}

function planNeeds(st: WizardState): readonly string[] {
  if (st.plan === undefined) {
    return ['plan evaluation']
  }
  return [
    driftClean(st) ? '' : 'clean binding drift check',
    st.plan.replacesLiveApp && !st.replaceLiveAcknowledged ? 'live app acknowledgement' : '',
  ]
}

function promotionNeeds(st: WizardState, profile: EnvironmentProfile): string {
  const governed = profile.id !== 'DV'
  const blank = (value: string, need: string): string => (value.trim() === '' ? need : '')
  const needs = [
    governed && st.releaseNotes.trim() === '' ? 'change notes' : '',
    governed && !st.cncReviewed ? 'CNC review' : '',
    profile.requireSignature ? blank(st.signingKeyId, 'signing key ID') : '',
    profile.requireSignature ? blank(st.signingPrivateKeyHex, 'signing key') : '',
    ...planNeeds(st),
  ].filter((need) => need !== '')
  return needs.length > 0 ? `Needs: ${needs.join(', ')}` : ''
}

// R13.B7: promotion needs a clean drift run against the target from this plan evaluation.
function driftClean(st: WizardState): boolean {
  return st.drift?.every((report) => report.status === 'ok') === true
}

function noteLiveVersion(st: WizardState, version: string | undefined): void {
  st.liveVersion = version
  st.knownVersions = [...new Set([...st.knownVersions, ...(version ? [version] : [])])]
}

function updateProfileUrl(st: WizardState, nextUrl: string): void {
  st.profiles = st.profiles.map((p) =>
    p.id === st.targetStage ? { ...p, aisBaseUrl: nextUrl } : p,
  )
  try {
    saveEnvironmentProfiles(st.profiles)
  } catch {
    // Allow partial typing before HTTPS URL is complete.
  }
}

async function defaultConnectTargetAis(
  stage: EnvironmentStage,
  req: TargetAisConnectRequest,
): Promise<TargetAisConnection> {
  const auth = createAisTokenAuthClient({
    baseUrl: req.aisBaseUrl,
    deviceName: 'e1-stacks-promoter',
    environment: req.environment,
    role: req.role || '*ALL',
  })
  const session = await auth.login({ username: req.username, password: req.password })
  const enterpriseOne = connectAisRest({ auth: { mode: 'token', session } })
  return {
    stage,
    aisBaseUrl: req.aisBaseUrl,
    enterpriseOne,
    logout: () => auth.logout(session),
  }
}

interface ResolvedCatalogTarget {
  readonly enterpriseOne: EnterpriseOne
  readonly targetIdentity: string
}

type TargetDestinationResolution =
  | { readonly ok: true; readonly target: ResolvedCatalogTarget }
  | { readonly ok: false; readonly message: string }

function normalizeTargetEnvironment(raw: string | undefined): string {
  return (raw ?? '').trim().toUpperCase()
}

function resolveTargetDestination(
  st: WizardState,
  profile: EnvironmentProfile,
  fallback: EnterpriseOne,
): TargetDestinationResolution {
  const wanted = normalizeTargetEnvironment(profile.jdeEnvironment)
  if (st.targetConnection !== undefined && st.targetConnection.stage === st.targetStage) {
    const conn = st.targetConnection
    const connectedEnv = normalizeTargetEnvironment(conn.enterpriseOne.user.environment)
    if (connectedEnv !== wanted) {
      return {
        ok: false,
        message: `Connected target ${conn.aisBaseUrl} reports ${connectedEnv || 'unknown'}, which does not match selected ${wanted}. Nothing was sent to JD Edwards.`,
      }
    }
    return {
      ok: true,
      target: {
        enterpriseOne: conn.enterpriseOne,
        targetIdentity: resolveTargetIdentity({
          enterpriseOne: conn.enterpriseOne,
          targetIdentity: conn.aisBaseUrl,
        }),
      },
    }
  }
  if (profile.aisBaseUrl.trim() !== '') {
    return {
      ok: false,
      message: `Connect to ${profile.label} (${profile.jdeEnvironment}) before continuing. The current session is not the selected target. Nothing was sent to JD Edwards.`,
    }
  }
  const currentEnv = normalizeTargetEnvironment(fallback.user.environment)
  if (currentEnv !== wanted) {
    return {
      ok: false,
      message: `Selected target ${profile.label} (${profile.jdeEnvironment}) is not connected, and the current session is ${currentEnv || 'unknown'}. Connect a ${profile.jdeEnvironment} target AIS session or select ${currentEnv || 'the connected environment'}. Nothing was sent to JD Edwards.`,
    }
  }
  return {
    ok: true,
    target: {
      enterpriseOne: fallback,
      targetIdentity: resolveTargetIdentity({ enterpriseOne: fallback }),
    },
  }
}

function buildReviewedEnvelope(
  spec: StackSpec,
  profile: EnvironmentProfile,
  target: ResolvedCatalogTarget,
): SessionExecutionEnvelope {
  return buildSessionExecutionEnvelope({
    spec,
    enterpriseOne: target.enterpriseOne,
    environment: profile.jdeEnvironment,
    targetIdentity: target.targetIdentity,
  })
}

function buildCurrentEnvelope(
  spec: StackSpec,
  target: ResolvedCatalogTarget,
): SessionExecutionEnvelope {
  return buildSessionExecutionEnvelope({
    spec,
    enterpriseOne: target.enterpriseOne,
    targetIdentity: target.targetIdentity,
  })
}

type ReviewedLiveResolution =
  | {
      readonly ok: true
      readonly reviewedLiveText: string | null
      readonly reviewedEnvelope: SessionExecutionEnvelope
    }
  | { readonly ok: false; readonly message: string }

function reviewRequiredStatus(): WizardStatus {
  return {
    tone: 'danger',
    headline: 'Review the live Stack first',
    guidance:
      'Review the live app before promoting or rolling back. Nothing was sent to JD Edwards; evaluate the plan to review the live app, then try again.',
  }
}

async function ensureReviewedLive(options: {
  readonly st: WizardState
  readonly spec: StackSpec
  readonly profile: EnvironmentProfile
  readonly target: ResolvedCatalogTarget
  readonly trustManifest?: StackTrustManifest | undefined
}): Promise<ReviewedLiveResolution> {
  const { st, spec, profile, target, trustManifest } = options
  const cachedLiveText = st.reviewedLiveText
  const cachedEnvelope = st.reviewedEnvelope
  if (
    st.reviewedTargetStage === st.targetStage &&
    cachedLiveText !== undefined &&
    cachedEnvelope !== undefined
  ) {
    return { ok: true, reviewedLiveText: cachedLiveText, reviewedEnvelope: cachedEnvelope }
  }
  const trustPolicy = resolveStudioTrustPolicy(profile.jdeEnvironment, {
    trustManifest,
    signingKeyId: st.signingKeyId,
    signingPrivateKeyHex: st.signingPrivateKeyHex,
    generatedPublicKeyHex: st.generatedSigningPublicKeyHex,
    allowSelfDerivedPin: isNonProductionJdeEnvironment(profile.jdeEnvironment),
  })
  if (!trustPolicy.ok) {
    return { ok: false, message: `${trustPolicy.error} Nothing was sent to JD Edwards.` }
  }
  try {
    const revision = await loadJdeStackRevision(
      target.enterpriseOne.client,
      spec.meta.id,
      undefined,
      {
        ...resolveHostTrustPolicy(profile.jdeEnvironment),
        ...trustPolicy.verifyOptions,
        environment: profile.jdeEnvironment,
        ...(isNonProductionJdeEnvironment(profile.jdeEnvironment)
          ? { requireSignature: false }
          : {}),
      },
    )
    const { client, user } = target.enterpriseOne
    const role = roleOrDefault(user.role)
    const catalog = await loadJdeStackCatalog(client, user.userId, undefined, role)
    noteLiveVersion(st, catalog.stacks.find((entry) => entry.id === spec.meta.id)?.version ?? '')
    const reviewedEnvelope = buildReviewedEnvelope(spec, profile, target)
    st.previousSpec = revision.spec
    st.reviewedLiveText = revision.rawText
    st.reviewedTargetStage = st.targetStage
    st.reviewedEnvelope = reviewedEnvelope
    st.previousSpecNote = revision.present
      ? `Comparing with the published version of "${spec.meta.title}" in ${profile.jdeEnvironment}.`
      : `"${spec.meta.title}" has not been published to ${profile.jdeEnvironment} yet.`
    return { ok: true, reviewedLiveText: revision.rawText, reviewedEnvelope }
  } catch {
    return {
      ok: false,
      message: `Check your connection and access to the Player catalog in ${profile.jdeEnvironment}, then evaluate the plan again.`,
    }
  }
}

function beginWizardOp(st: WizardState, render: () => void, write = false): () => void {
  st.activeOps += 1
  if (write) {
    st.activeWriteOps += 1
  }
  st.busy = true
  render()
  let finished = false
  return () => {
    if (finished) {
      return
    }
    finished = true
    st.activeOps = Math.max(0, st.activeOps - 1)
    if (write) {
      st.activeWriteOps = Math.max(0, st.activeWriteOps - 1)
    }
    st.busy = st.activeOps > 0
    if (st.activeWriteOps === 0 && st.deferredDisconnectConn !== undefined) {
      const deferred = st.deferredDisconnectConn
      st.deferredDisconnectConn = undefined
      void deferred.logout?.().catch(() => undefined)
    }
    render()
  }
}

async function disconnectTargetConnection(st: WizardState): Promise<void> {
  const conn = st.targetConnection
  st.targetConnection = undefined
  st.previousSpec = undefined
  st.previousSpecNote = undefined
  st.liveVersion = undefined
  st.knownVersions = []
  st.reviewedLiveText = undefined
  st.reviewedEnvelope = undefined
  st.reviewedTargetStage = undefined
  if (conn?.logout !== undefined) {
    if (st.activeWriteOps > 0) {
      st.deferredDisconnectConn = conn
      return
    }
    await conn.logout().catch(() => undefined)
  }
}

function wizardSecrets(st: WizardState, extra?: string): readonly (string | undefined)[] {
  return [extra, st.signingPrivateKeyHex, st.targetPassword, st.gitToken]
}

function isCurrentOp(st: WizardState, opGen: number): boolean {
  return !st.closed && st.opGen === opGen
}

async function runConnectAndFetchDiff(options: {
  readonly st: WizardState
  readonly spec: StackSpec
  readonly fallbackE1: EnterpriseOne
  readonly trustManifest?: StackTrustManifest | undefined
  readonly factory?:
    | ((request: TargetAisConnectRequest) => Promise<TargetAisConnection>)
    | undefined
  readonly render: () => void
}): Promise<void> {
  const { st, spec, fallbackE1, trustManifest, factory, render } = options
  const profile = activeProfileOf(st)
  if (profile.aisBaseUrl.trim() === '') {
    st.status = {
      tone: 'danger',
      headline: 'Enter a target AIS URL',
      guidance: `Provide the HTTPS AIS Server URL for ${profile.label} before connecting.`,
    }
    render()
    return
  }
  if (st.targetUsername.trim() === '' || st.targetPassword === '') {
    st.status = {
      tone: 'danger',
      headline: 'Target credentials required',
      guidance: `Enter your ${profile.jdeEnvironment} username and password to compare versions and publish.`,
    }
    render()
    return
  }
  const connectGen = ++st.connectGen
  const targetStage = st.targetStage
  const password = st.targetPassword
  const isCurrent = () =>
    !st.closed && st.connectGen === connectGen && st.targetStage === targetStage
  st.status = undefined
  const endOp = beginWizardOp(st, render)
  try {
    await disconnectTargetConnection(st)
    if (!isCurrent()) {
      return
    }
    const req: TargetAisConnectRequest = {
      aisBaseUrl: profile.aisBaseUrl.trim(),
      username: st.targetUsername.trim(),
      password,
      environment: profile.jdeEnvironment,
      role: st.targetRole.trim() || '*ALL',
    }
    const conn = factory ? await factory(req) : await defaultConnectTargetAis(targetStage, req)
    if (!isCurrent()) {
      await conn.logout?.().catch(() => undefined)
      return
    }
    st.targetConnection = conn
    st.targetPassword = ''
    await finishConnectedTarget({
      st,
      spec,
      profile,
      fallbackE1,
      trustManifest,
      isCurrent,
      render,
    })
  } catch (caught: unknown) {
    if (!isCurrent()) {
      return
    }
    st.status = {
      tone: 'danger',
      headline: 'Could not connect to the target environment',
      guidance: 'Check the server address, username, password and role, then connect again.',
      details: redactWizardFailure(caught, wizardSecrets(st, password)),
    }
  } finally {
    endOp()
  }
}

async function finishConnectedTarget(options: {
  readonly st: WizardState
  readonly spec: StackSpec
  readonly profile: EnvironmentProfile
  readonly fallbackE1: EnterpriseOne
  readonly trustManifest?: StackTrustManifest | undefined
  readonly isCurrent: () => boolean
  readonly render: () => void
}): Promise<void> {
  const { st, spec, profile, fallbackE1, trustManifest, isCurrent, render } = options
  const destination = resolveTargetDestination(st, profile, fallbackE1)
  if (destination.ok) {
    const review = await ensureReviewedLive({
      st,
      spec,
      profile,
      target: destination.target,
      trustManifest,
    })
    if (!isCurrent()) {
      return
    }
    if (!review.ok) {
      st.status = {
        tone: 'danger',
        headline: 'Could not read the live app',
        guidance: review.message,
      }
      return
    }
  }
  await runEvaluatePlan(st, spec, fallbackE1, render, trustManifest)
  if (isCurrent() && st.status === undefined) {
    st.status = {
      tone: 'info',
      headline: `Connected to ${profile.label} (${profile.jdeEnvironment})`,
      guidance: st.previousSpecNote ?? '',
    }
  }
}

function resolveSigningConfig(st: WizardState): StackSigningConfig | undefined {
  const privateKeyHex = st.signingPrivateKeyHex.trim()
  const keyId = st.signingKeyId.trim()
  if (privateKeyHex === '' && keyId === '') {
    return undefined
  }
  return { privateKeyHex, keyId }
}

function clearSigningPrivateKey(st: WizardState): void {
  st.signingPrivateKeyHex = ''
  st.generatedPrivateKeyVisible = false
  st.custodianKey = 'closed'
  st.signingNotice = ''
}

function resetSigningKeyMaterial(st: WizardState): void {
  clearSigningPrivateKey(st)
  st.generatedSigningPublicKeyHex = ''
}

function generateSigningKey(st: WizardState, render: () => void): void {
  const pair = generateEd25519SigningKeyPair()
  st.signingPrivateKeyHex = pair.privateKeyHex
  st.generatedSigningPublicKeyHex = pair.publicKeyHex
  st.generatedPrivateKeyVisible = true
  st.custodianKey = 'closed'
  st.signingNotice = 'New signing key pair generated. Copy or download the private key now.'
  saveSigningPublicKey(st.signingKeyId, pair.publicKeyHex)
  render()
}

function copySigningPrivateKey(st: WizardState, render: () => void): void {
  const privateKeyHex = st.signingPrivateKeyHex.trim()
  if (privateKeyHex === '') {
    return
  }
  const clipboard = navigator.clipboard
  if (clipboard === undefined) {
    st.signingNotice = 'Clipboard is unavailable. Download the private key instead.'
    render()
    return
  }
  void clipboard
    .writeText(privateKeyHex)
    .then(() => {
      st.signingNotice = 'Private key copied to clipboard. Store it securely outside the browser.'
      render()
    })
    .catch(() => {
      st.signingNotice = 'Could not copy the private key. Download it instead.'
      render()
    })
}

function downloadSigningPrivateKey(st: WizardState, render: () => void): void {
  const privateKeyHex = st.signingPrivateKeyHex.trim()
  if (privateKeyHex === '') {
    return
  }
  const keyId = st.signingKeyId.trim()
  const text = [
    'Rondo Ed25519 Stack signing key',
    `keyId: ${keyId}`,
    `publicKeyHex: ${st.generatedSigningPublicKeyHex}`,
    `privateKeyHex: ${privateKeyHex}`,
    '',
  ].join('\n')
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'rondo-ed25519-signing-key.txt'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
  st.signingNotice = 'Signing key downloaded. Store the file securely outside the browser.'
  render()
}

async function runEvaluatePlan(
  st: WizardState,
  spec: StackSpec,
  enterpriseOne: EnterpriseOne,
  render: () => void,
  trustManifest?: StackTrustManifest,
): Promise<void> {
  const profile = activeProfileOf(st)
  const destination = resolveTargetDestination(st, profile, enterpriseOne)
  if (!destination.ok) {
    st.plan = undefined
    st.status = {
      tone: 'danger',
      headline: 'Target destination not confirmed',
      guidance: destination.message,
    }
    render()
    return
  }
  const activeE1 = destination.target.enterpriseOne
  st.status = undefined
  const endOp = beginWizardOp(st, render)
  st.drift = undefined
  try {
    const review = await ensureReviewedLive({
      st,
      spec,
      profile,
      target: destination.target,
      trustManifest,
    })
    if (!review.ok) {
      st.plan = undefined
      st.status = {
        tone: 'danger',
        headline: 'Could not read the live app',
        guidance: review.message,
      }
      return
    }
    st.drift = await checkStackBindingDrift(spec, activeE1)
    st.plan = await buildPromotionPlan({
      spec,
      previousSpec: st.previousSpec,
      targetProfile: profile,
      version: st.version,
      releaseNotes: st.releaseNotes,
      cncReviewed: st.cncReviewed,
      replaceLiveAcknowledged: st.replaceLiveAcknowledged,
      signedBy: activeE1.user.userId,
      signing: resolveSigningConfig(st),
      rolloutPolicy: {
        ring: st.rolloutRing,
        percentage: RING_PERCENTAGES[st.rolloutRing],
        allowedEnvironments: [profile.jdeEnvironment],
      },
    })
  } catch (caught: unknown) {
    st.plan = undefined
    st.status = {
      tone: 'danger',
      headline: 'Could not evaluate the plan',
      guidance: 'Check the release version and signing key, then evaluate the plan again.',
      details: redactWizardFailure(caught, [
        st.signingPrivateKeyHex,
        st.targetPassword,
        st.gitToken,
      ]),
    }
  } finally {
    endOp()
  }
}

const PRE_SEND_ERROR_NAMES = new Set([
  'AttemptConflictError',
  'CheckpointWriteError',
  'DurabilityPolicyError',
  'JdeConfigurationError',
])

const PRE_SEND_REFUSAL_RE =
  /\b(?:nothing was sent to jd edwards|fix preflight errors|exceeds the enterpriseone media object size limit|rollback requires both|execution envelope|signing key|ed25519|durable claim|active claim|unresolved claim|attempt conflict)\b/i

function redactWizardFailure(caught: unknown, secrets: readonly (string | undefined)[]): string {
  const raw = caught instanceof Error ? caught.message : String(caught)
  let text = raw.replaceAll(/[\r\n\u0085\u2028\u2029]+/g, ' ').trim()
  for (const secret of secrets) {
    if (secret) {
      text = text
        .replaceAll(secret, '[redacted]')
        .replaceAll(JSON.stringify(secret).slice(1, -1), '[redacted]')
    }
  }
  text = text
    .replaceAll(/\b(Bearer\s+)\S+/gi, '$1[redacted]')
    .replaceAll(/\b(jde-AIS-Auth\s*[:=]\s*)\S+/gi, '$1[redacted]')
    .replaceAll(/\b((?:password|token|privateKeyHex)\s*[:=]\s*)\S+/gi, '$1[redacted]')
  return text.slice(0, 500)
}

function isPreSendRefusal(caught: unknown): boolean {
  if (isOutcomeUnknownError(caught)) {
    return false
  }
  if (typeof caught === 'object' && caught !== null) {
    const ext = caught as { readonly dispatch?: unknown; readonly name?: unknown }
    if (ext.dispatch === 'not-sent') {
      return true
    }
    if (typeof ext.name === 'string' && PRE_SEND_ERROR_NAMES.has(ext.name)) {
      return true
    }
  }
  const message = caught instanceof Error ? caught.message : String(caught)
  return PRE_SEND_REFUSAL_RE.test(message)
}

function statusFromThrownJdeWrite(
  action: 'Promotion' | 'Rollback',
  caught: unknown,
  secrets: readonly (string | undefined)[],
): WizardStatus {
  const details = redactWizardFailure(caught, secrets)
  if (isPreSendRefusal(caught)) {
    return {
      tone: 'danger',
      headline: `${action} failed`,
      guidance:
        'Nothing was sent to JD Edwards. Review the details and fix the issue before trying again.',
      details,
    }
  }
  return statusFromJdeWrite(action, { status: 'unknown', message: details })
}

function statusFromJdeWrite(
  action: 'Promotion' | 'Rollback',
  result: { readonly status: 'success' | 'failure' | 'unknown'; readonly message: string },
  secrets: readonly (string | undefined)[] = [],
): WizardStatus {
  const details = result.message !== '' ? redactWizardFailure(result.message, secrets) : ''
  return {
    tone: result.status === 'unknown' ? 'warning' : 'danger',
    headline: result.status === 'unknown' ? `${action} unconfirmed` : `${action} failed`,
    guidance:
      result.status === 'unknown'
        ? 'Check the published version in the EnterpriseOne Player catalog before trying again.'
        : 'Review the details and check the live app before trying again.',
    details,
  }
}

function buildPromotionSuccessStatus(
  spec: StackSpec,
  st: WizardState,
  plan: PromotionPlan,
): WizardStatus {
  const targetNote =
    st.targetConnection !== undefined
      ? `direct ${st.targetConnection.aisBaseUrl}`
      : plan.targetProfile.jdeEnvironment
  return {
    tone: 'success',
    headline: `Promoted ${spec.meta.title} v${plan.version}`,
    guidance: `Published to the EnterpriseOne Player catalog (${targetNote}).`,
  }
}

function buildPublishSignOption(st: WizardState): {
  readonly signing?: StackSigningConfig | undefined
} {
  const signing = resolveSigningConfig(st)
  return signing !== undefined ? { signing } : {}
}

function resolvePromotionVerifyOptions(
  environment: string,
  st: WizardState,
  trustManifest: StackTrustManifest | undefined,
): VerifyStackEnvelopeOptions | undefined {
  return resolveStudioTrustVerifyOptions(environment, {
    trustManifest,
    signingKeyId: st.signingKeyId,
    signingPrivateKeyHex: st.signingPrivateKeyHex,
    generatedPublicKeyHex: st.generatedSigningPublicKeyHex,
  })
}

function roleOrDefault(role: string | undefined): string {
  const clean = role?.trim() ?? ''
  return clean !== '' ? clean : '*ALL'
}

function optionalText(value: string): string | undefined {
  const clean = value.trim()
  return clean !== '' ? clean : undefined
}

function applyPromotionResult(
  st: WizardState,
  spec: StackSpec,
  plan: PromotionPlan,
  result: PublishStackResult,
  secrets: readonly (string | undefined)[],
): void {
  noteLiveVersion(st, result.status === 'success' ? plan.version : st.liveVersion)
  st.status =
    result.status === 'success'
      ? buildPromotionSuccessStatus(spec, st, plan)
      : statusFromJdeWrite('Promotion', result, secrets)
}

type ResolvedStudioCatalogJournal = Extract<
  ReturnType<typeof resolveStudioCatalogJournal>,
  { readonly ok: true }
>

type CatalogOperationResolution =
  | {
      readonly ok: true
      readonly target: ResolvedCatalogTarget
      readonly journal: ResolvedStudioCatalogJournal
    }
  | { readonly ok: false; readonly headline: string; readonly message: string }

function resolveCatalogOperation(
  st: WizardState,
  profile: EnvironmentProfile,
  enterpriseOne: EnterpriseOne,
): CatalogOperationResolution {
  const destination = resolveTargetDestination(st, profile, enterpriseOne)
  if (!destination.ok) {
    return {
      ok: false,
      headline: 'Target destination not confirmed',
      message: destination.message,
    }
  }
  const journal = resolveStudioCatalogJournal()
  if (!journal.ok) {
    return {
      ok: false,
      headline: 'Durable storage unavailable',
      message: journal.message,
    }
  }
  return { ok: true, target: destination.target, journal }
}

async function runPromotePublish(
  st: WizardState,
  spec: StackSpec,
  enterpriseOne: EnterpriseOne,
  render: () => void,
  trustManifest?: StackTrustManifest,
): Promise<void> {
  if (st.busy) {
    return
  }
  if (st.reviewedEnvelope === undefined) {
    st.status = reviewRequiredStatus()
    render()
    return
  }
  const endOp = beginWizardOp(st, render, true)
  try {
    await executePromotePublish(st, spec, enterpriseOne, render, trustManifest)
  } finally {
    endOp()
  }
}

async function executePromotePublish(
  st: WizardState,
  spec: StackSpec,
  enterpriseOne: EnterpriseOne,
  render: () => void,
  trustManifest?: StackTrustManifest,
): Promise<void> {
  await runEvaluatePlan(st, spec, enterpriseOne, render, trustManifest)
  const plan = st.plan
  if (!plan?.ready || !driftClean(st)) {
    return
  }
  const profile = activeProfileOf(st)
  const operation = resolveCatalogOperation(st, profile, enterpriseOne)
  if (!operation.ok) {
    st.status = { tone: 'danger', headline: operation.headline, guidance: operation.message }
    render()
    return
  }
  const reviewedLiveText = st.reviewedLiveText
  const reviewedEnvelope = st.reviewedEnvelope
  if (reviewedLiveText === undefined || reviewedEnvelope === undefined) {
    st.status = reviewRequiredStatus()
    render()
    return
  }
  const activeE1 = operation.target.enterpriseOne
  const opGen = ++st.opGen
  const signingSecret = st.signingPrivateKeyHex
  const expectedEnvelope = reviewedEnvelope
  const currentEnvelope = buildCurrentEnvelope(spec, operation.target)
  const verifyOptions = resolvePromotionVerifyOptions(
    plan.targetProfile.jdeEnvironment,
    st,
    trustManifest,
  )
  try {
    const publishResult = await publishJdeStackSpec(activeE1.client, spec, {
      category: 'Operations',
      role: roleOrDefault(activeE1.user.role),
      environment: plan.targetProfile.jdeEnvironment,
      status: 'published',
      version: plan.version,
      notes: optionalText(plan.releaseNotes),
      reviewedLiveText,
      expectedEnvelope,
      currentEnvelope,
      journalStore: operation.journal.store,
      admit: () => isCurrentOp(st, opGen),
      ...(verifyOptions !== undefined ? { verifyOptions } : {}),
      ...buildPublishSignOption(st),
    })
    if (isCurrentOp(st, opGen)) {
      applyPromotionResult(st, spec, plan, publishResult, wizardSecrets(st, signingSecret))
    }
  } catch (caught: unknown) {
    if (isCurrentOp(st, opGen)) {
      st.status = statusFromThrownJdeWrite('Promotion', caught, wizardSecrets(st, signingSecret))
    }
  } finally {
    clearSigningPrivateKey(st)
  }
}

async function runPromoteRollback(
  st: WizardState,
  spec: StackSpec,
  enterpriseOne: EnterpriseOne,
  render: () => void,
  trustManifest?: StackTrustManifest,
): Promise<void> {
  if (st.busy) {
    return
  }
  const profile = activeProfileOf(st)
  const operation = resolveCatalogOperation(st, profile, enterpriseOne)
  if (!operation.ok) {
    st.status = { tone: 'danger', headline: operation.headline, guidance: operation.message }
    render()
    return
  }
  if (st.reviewedEnvelope === undefined) {
    st.status = reviewRequiredStatus()
    render()
    return
  }
  const targetVersion = st.rollbackVersion.trim()
  const activeE1 = operation.target.enterpriseOne
  const opGen = ++st.opGen
  st.status = undefined
  const endOp = beginWizardOp(st, render, true)
  try {
    const review = await ensureReviewedLive({
      st,
      spec,
      profile,
      target: operation.target,
      trustManifest,
    })
    if (!review.ok) {
      st.status = {
        tone: 'danger',
        headline: 'Could not read the live app',
        guidance: review.message,
      }
      return
    }
    const expectedEnvelope = review.reviewedEnvelope
    const currentEnvelope = buildCurrentEnvelope(spec, operation.target)
    const verifyOptions = resolvePromotionVerifyOptions(profile.jdeEnvironment, st, trustManifest)
    const rollbackResult = await rollbackJdeStackVersion(activeE1.client, {
      stackId: spec.meta.id,
      targetVersion,
      role: roleOrDefault(activeE1.user.role),
      environment: profile.jdeEnvironment,
      reviewedLiveText: review.reviewedLiveText,
      reason: st.rollbackReason.trim(),
      expectedEnvelope,
      currentEnvelope,
      journalStore: operation.journal.store,
      admit: () => isCurrentOp(st, opGen),
      ...(verifyOptions !== undefined ? { verifyOptions } : {}),
    })
    if (!isCurrentOp(st, opGen)) {
      return
    }
    if (rollbackResult.status !== 'success') {
      st.status = statusFromJdeWrite('Rollback', rollbackResult, wizardSecrets(st))
      return
    }
    noteLiveVersion(st, targetVersion)
    st.status = {
      tone: 'info',
      headline: `Rolled back ${spec.meta.title}`,
      guidance: `Restored version ${targetVersion} in the EnterpriseOne Player catalog.`,
    }
  } catch (caught: unknown) {
    if (isCurrentOp(st, opGen)) {
      st.status = statusFromThrownJdeWrite('Rollback', caught, wizardSecrets(st))
    }
  } finally {
    endOp()
  }
}

function copyGitBundleToClipboard(
  st: WizardState,
  spec: StackSpec,
  enterpriseOne: EnterpriseOne,
  render: () => void,
): void {
  const profile = activeProfileOf(st)
  const bundle = buildGitStackBundle({
    spec,
    buildVersion: st.version.trim() || '1.0.0',
    environment: profile.jdeEnvironment,
    author: enterpriseOne.user.userId,
    changelogNote: st.releaseNotes,
  })
  const fileNames = Object.keys(bundle.files).join(', ')
  void navigator.clipboard
    ?.writeText(bundle.files[`${bundle.stackDir}/stack.json`] ?? '')
    .catch(() => undefined)
  st.status = {
    tone: 'success',
    headline: 'Canonical Git stack.json copied',
    guidance: `Bundle prepared (${Object.keys(bundle.files).length} files: ${fileNames}).`,
  }
  render()
}

function buildGitPullRequestContext(
  st: WizardState,
  spec: StackSpec,
  enterpriseOne: EnterpriseOne,
): {
  readonly version: string
  readonly environment: string
  readonly input: OpenGitPullRequestInput
  readonly scopeKey: string
} {
  const profile = activeProfileOf(st)
  const version = st.version.trim() || '1.0.0'
  const bundle = buildGitStackBundle({
    spec,
    buildVersion: version,
    environment: profile.jdeEnvironment,
    author: enterpriseOne.user.userId,
    changelogNote: st.releaseNotes,
  })
  const slug = spec.meta.id.replace(/[^a-zA-Z0-9_-]/g, '-')
  const safeVer = version.replace(/[^a-zA-Z0-9._-]/g, '-')
  const headBranch = `rondo/${slug}-v${safeVer}-${profile.id.toLowerCase()}`
  const apiBaseUrl = st.gitApiBaseUrl.trim() || undefined
  const repository = st.gitRepository.trim()
  const baseBranch = st.gitBaseBranch.trim() || 'main'
  const input: OpenGitPullRequestInput = {
    provider: st.gitProvider,
    apiBaseUrl,
    repository,
    baseBranch,
    headBranch,
    commitMessage: `chore(stacks): promote ${spec.meta.id} v${version} (${profile.jdeEnvironment})`,
    title: `Promote ${spec.meta.title} v${version} → ${profile.id} (${profile.jdeEnvironment})`,
    description:
      st.releaseNotes.trim() ||
      `Canonical Rondo Stack bundle for ${spec.meta.id} v${version} targeting ${profile.jdeEnvironment}.`,
    token: st.gitToken,
    files: bundle.files,
  }
  const scopeKey = studioScopeKey({
    kind: 'studioGitPullRequest',
    endpoint: apiBaseUrl ?? GIT_PROVIDER_PRESETS[st.gitProvider].defaultApiBaseUrl,
    environment: profile.jdeEnvironment,
    username: enterpriseOne.user.userId,
    targetId: `${st.gitProvider}:${repository}`,
    detail: headBranch,
  })
  return { version, environment: profile.jdeEnvironment, input, scopeKey }
}

function statusFromGitPrError(caught: unknown): WizardStatus {
  const isConflict =
    typeof caught === 'object' &&
    caught !== null &&
    (caught as { readonly name?: unknown }).name === 'AttemptConflictError'
  return isConflict
    ? {
        tone: 'warning',
        headline: 'Unconfirmed pull request blocks retry',
        guidance:
          'An earlier pull request for this branch was not confirmed. Check the repository before trying again.',
      }
    : {
        tone: 'danger',
        headline: 'Could not confirm the pull request',
        guidance:
          'Check the repository, branch and token permissions. Look for an existing pull request before trying again.',
      }
}

async function runOpenGitPullRequest(options: {
  readonly st: WizardState
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly opener?:
    | ((input: OpenGitPullRequestInput) => Promise<OpenGitPullRequestResult>)
    | undefined
  readonly render: () => void
}): Promise<void> {
  const { st, spec, enterpriseOne, opener, render } = options
  const journal = resolveStudioCatalogJournal()
  if (!journal.ok) {
    st.status = {
      tone: 'danger',
      headline: 'Durable storage unavailable',
      guidance: journal.message,
    }
    render()
    return
  }
  const ctx = buildGitPullRequestContext(st, spec, enterpriseOne)
  st.status = undefined
  const endOp = beginWizardOp(st, render)
  try {
    const intent = compileStudioGitPullRequestIntent({
      provider: ctx.input.provider,
      apiBaseUrl: ctx.input.apiBaseUrl,
      repository: ctx.input.repository,
      baseBranch: ctx.input.baseBranch,
      headBranch: ctx.input.headBranch,
      stackId: spec.meta.id,
      version: ctx.version,
      environment: ctx.environment,
      files: ctx.input.files,
    })
    const execution = await runStudioDurableIntent({
      scopeKey: ctx.scopeKey,
      intent,
      journalStore: journal.store,
      releaseOnTerminal: true,
      admit: () => !st.closed,
      transports: {
        studioGitPullRequest: { input: ctx.input, opener },
      },
    })
    if (st.closed || execution.kind !== 'studioGitPullRequest') {
      return
    }
    const { result } = execution
    st.gitToken = ''
    st.status = {
      tone: 'success',
      headline: `Opened pull request #${result.number}`,
      guidance: `Committed ${result.filesCommitted} files to ${result.branch}: ${result.url}`,
    }
  } catch (caught: unknown) {
    if (!st.closed) {
      st.status = statusFromGitPrError(caught)
    }
  } finally {
    endOp()
  }
}

/** Names the JDE objects a catalog publish touches. Shared by Promote and Quick Publish. */
export function renderJdeImpactBanner(orchestration: string, environment: string): RemixNode {
  return (
    <Banner
      tone="info"
      headline="What this changes in JDE"
      guidance={`Publishing calls ${orchestration} in ${environment}, which updates the Player catalog table F55STACKS. It does not change JDE security (F00950 / F00950W): operators still need access to each service the app calls. Classic Page .zip files are not sent from this dialog: build one in Export / Deploy, then upload it in OMW Web (P98220W / P98220U).`}
    />
  )
}

/** Ghost button with a chevron that opens a section, in place of a native disclosure triangle. */
export function renderDisclosure(options: {
  readonly open: boolean
  readonly label: string
  readonly onToggle: () => void
  readonly children: RemixNode
}): RemixNode {
  return (
    <div mix={advancedRow}>
      <Button size="sm" variant="ghost" ariaExpanded={options.open} onPress={options.onToggle}>
        <Icon name={options.open ? 'chevronDown' : 'chevronRight'} size={13} />
        {options.label}
      </Button>
      {options.open ? <div mix={advancedBox}>{options.children}</div> : null}
    </div>
  )
}

export interface SuggestFieldProps {
  readonly id: string
  readonly label: string
  readonly hint?: string | undefined
  readonly value: string
  readonly options: readonly string[]
  readonly onChange: (value: string) => void
}

/** Text field whose native suggestions never stop the operator typing another value. A chevron shows when there is something to suggest. */
export function SuggestField(handle: Handle<SuggestFieldProps>) {
  return () => {
    const { id, label, hint, value, options, onChange } = handle.props
    return (
      <Field id={id} label={label} hint={hint}>
        <span mix={suggestWrap}>
          <TextInput
            id={id}
            value={value}
            describedBy={hint ? `${id}-hint` : undefined}
            onChange={onChange}
            onInputRef={(el) => el.setAttribute('list', `${id}-options`)}
          />
          {options.length > 0 ? (
            <span aria-hidden="true" mix={suggestCue}>
              <Icon name="chevronDown" size={13} />
            </span>
          ) : null}
        </span>
        <datalist id={`${id}-options`}>
          {options.map((option) => (
            <option key={option} value={option} />
          ))}
        </datalist>
      </Field>
    )
  }
}

function renderGitPrBox(options: {
  readonly st: WizardState
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly opener?:
    | ((input: OpenGitPullRequestInput) => Promise<OpenGitPullRequestResult>)
    | undefined
  readonly onRender: () => void
}): RemixNode {
  const { st, spec, enterpriseOne, opener, onRender } = options
  if (!st.gitPrOpen) {
    return null
  }
  const preset = GIT_PROVIDER_PRESETS[st.gitProvider]
  return (
    <div mix={[card, targetConnBox]}>
      <div mix={planHeader}>
        <strong>Open Git pull request</strong>
        <StatusBadge tone="info" icon="info" label="Token stays in memory only" />
      </div>
      <div mix={credGrid}>
        <SelectField
          id="promo-git-provider"
          label="Git provider"
          value={st.gitProvider}
          options={[
            { value: 'github', label: GIT_PROVIDER_PRESETS.github.label },
            { value: 'gitlab', label: GIT_PROVIDER_PRESETS.gitlab.label },
            { value: 'azure-devops', label: GIT_PROVIDER_PRESETS['azure-devops'].label },
          ]}
          onChange={(val) => {
            if (val === 'github' || val === 'gitlab' || val === 'azure-devops') {
              st.gitProvider = val
              st.gitApiBaseUrl = GIT_PROVIDER_PRESETS[val].defaultApiBaseUrl
              onRender()
            }
          }}
        />
        <TextField
          id="promo-git-repo"
          label="Repository"
          hint={`Example: ${preset.repoPlaceholder.replace('e1-stacks', 'jde-apps')}`}
          value={st.gitRepository}
          onChange={(val) => {
            st.gitRepository = val
            onRender()
          }}
        />
      </div>
      <div mix={credGrid}>
        <TextField
          id="promo-git-api"
          label="API base URL (HTTPS)"
          hint={`Default: ${preset.defaultApiBaseUrl}`}
          value={st.gitApiBaseUrl}
          onChange={(val) => {
            st.gitApiBaseUrl = val
            onRender()
          }}
        />
        <TextField
          id="promo-git-base"
          label="Base branch"
          hint="Usually main or develop."
          value={st.gitBaseBranch}
          onChange={(val) => {
            st.gitBaseBranch = val
            onRender()
          }}
        />
      </div>
      <div mix={targetConnRow}>
        <TextField
          id="promo-git-token"
          type="password"
          label="Personal access token"
          hint="Use a token from GitHub, GitLab or Azure DevOps. Studio never saves it."
          value={st.gitToken}
          onChange={(val) => {
            st.gitToken = val
            onRender()
          }}
        />
        <Button
          size="sm"
          variant="secondary"
          disabled={st.busy}
          onPress={() =>
            void runOpenGitPullRequest({ st, spec, enterpriseOne, opener, render: onRender })
          }
        >
          Push and open pull request
        </Button>
      </div>
    </div>
  )
}

/** One badge per change kind, each with its own icon. Shared by Promote and Quick Publish. */
export const DIFF_KIND_BADGE = {
  added: { tone: 'success', icon: 'plus', label: 'Added' },
  removed: { tone: 'danger', icon: 'minusCircle', label: 'Removed' },
  changed: { tone: 'info', icon: 'pencil', label: 'Changed' },
} as const

type PlanPill = { tone: 'success' | 'warning' | 'danger'; icon: 'check' | 'alert'; label: string }

function planPills(plan: PromotionPlan, driftFindings: number): PlanPill[] {
  const writes = plan.manifest.writeOrchestrations.length
  const flags = [
    plan.diff.highestRisk === 'high' ? 'High risk' : '',
    writes > 0 ? `Writes JDE · ${writes}` : '',
    plan.signedEnvelope === undefined ? 'Unsigned' : '',
    driftFindings > 0 ? `Binding drift · ${driftFindings}` : '',
  ].filter((flag) => flag !== '')
  const flagPills = flags.map((label): PlanPill => ({ tone: 'warning', icon: 'alert', label }))
  if (!plan.ready || driftFindings > 0) {
    return [{ tone: 'danger', icon: 'alert', label: 'Blocked' }, ...flagPills]
  }
  return flags.length === 0
    ? [{ tone: 'success', icon: 'check', label: 'Ready to promote' }]
    : [{ tone: 'warning', icon: 'alert', label: 'No blockers' }, ...flagPills]
}

function renderReviewRequiredBanner(st: WizardState): RemixNode {
  if (st.reviewedEnvelope !== undefined) {
    return null
  }
  return (
    <Banner
      tone="warning"
      headline="Review the live app before promoting"
      guidance="Evaluate the plan to review the live app first. Promotion and rollback will not send anything to JD Edwards until the live app has been reviewed."
    />
  )
}

const DRIFT_STATUS_LABEL = {
  drift: 'Drifted',
  'version-drift': 'Release mismatch',
  error: 'Check failed',
} as const

function driftDetail(report: BindingDriftReport): string {
  if (report.errorMessage !== undefined) {
    return report.errorMessage
  }
  const missing =
    report.missingColumns.length > 0
      ? [`Missing from live reply: ${report.missingColumns.join(', ')}.`]
      : []
  return [...(report.contractIssues ?? []), ...missing].join(' ')
}

function renderDriftCheck(drift: readonly BindingDriftReport[], environment: string): RemixNode {
  const findings = drift.filter((report) => report.status !== 'ok')
  if (findings.length === 0) {
    return (
      <div mix={[muted, metaLine]}>
        {`Binding drift check passed: ${drift.length} service${drift.length === 1 ? '' : 's'} match${drift.length === 1 ? 'es' : ''} ${environment}.`}
      </div>
    )
  }
  return (
    <div>
      <strong>{`Binding drift found on ${environment}. Update the app or the service, then evaluate the plan again.`}</strong>
      <ul id="promo-drift-findings" mix={blockerList}>
        {findings.map((report) => (
          <li key={report.bindingKey}>
            {report.status === 'ok'
              ? ''
              : `${report.label}: ${DRIFT_STATUS_LABEL[report.status]}. ${driftDetail(report)}`}
          </li>
        ))}
      </ul>
    </div>
  )
}

function renderPlanSummary(
  plan: PromotionPlan,
  drift: readonly BindingDriftReport[],
  previousNote: string | undefined,
  handheld: boolean,
) {
  const driftFindings = drift.filter((report) => report.status !== 'ok').length
  const more = plan.diff.entries.length - 8
  return (
    <div mix={[card, planBox]}>
      <div mix={planHeader}>
        <strong>{`Promotion plan for ${plan.targetProfile.label} (${plan.targetProfile.jdeEnvironment})`}</strong>
        <span mix={footerGroup}>
          {planPills(plan, driftFindings).map((p) => (
            <StatusBadge key={p.label} {...p} />
          ))}
        </span>
      </div>
      {previousNote ? <div mix={[muted, metaLine]}>{previousNote}</div> : null}
      {plan.blockers.length > 0 ? (
        <ul mix={blockerList}>
          {plan.blockers.map((item) => (
            <li key={item}>
              {item
                .replace('an Ed25519 signing private key', 'a private signing key')
                .replace('Ed25519 signing', 'Signing')}
            </li>
          ))}
        </ul>
      ) : null}
      {renderDriftCheck(drift, plan.targetProfile.jdeEnvironment)}
      <div mix={[muted, metaLine]}>
        {`Changes: ${plan.diff.entries.length}${handheld ? ` · Rollout: ${plan.rolloutPolicy.percentage}%` : ''}${plan.signedEnvelope ? ` · Signed with key ${plan.signedEnvelope.keyId}` : ''}`}
      </div>
      {plan.diff.entries.length > 0 ? (
        <ul mix={diffList}>
          {plan.diff.entries.slice(0, 8).map((entry, idx) => (
            <li key={`${entry.category}-${entry.label}-${idx}`} mix={diffItem}>
              <StatusBadge {...DIFF_KIND_BADGE[entry.kind]} />
              {entry.risk === 'high' ? (
                <StatusBadge tone="warning" icon="alert" label="Writes JDE" />
              ) : null}
              <span>{`${entry.label}: ${entry.detail}`}</span>
            </li>
          ))}
          {more > 0 ? <li>{`+${more} more change${more === 1 ? '' : 's'}`}</li> : null}
        </ul>
      ) : null}
    </div>
  )
}

function renderTargetConnectionBox(options: {
  readonly st: WizardState
  readonly profile: EnvironmentProfile
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly trustManifest?: StackTrustManifest | undefined
  readonly targetClientFactory?:
    | ((request: TargetAisConnectRequest) => Promise<TargetAisConnection>)
    | undefined
  readonly onRender: () => void
}): RemixNode {
  const { st, profile, spec, enterpriseOne, trustManifest, targetClientFactory, onRender } = options
  if (profile.aisBaseUrl.trim() === '') {
    return null
  }
  const connected =
    st.targetConnection !== undefined && st.targetConnection.stage === st.targetStage
  return (
    <div mix={[card, targetConnBox]}>
      <div mix={planHeader}>
        <strong>{`Connection to ${profile.label}`}</strong>
        <StatusBadge
          icon={connected ? 'check' : 'info'}
          label={
            connected
              ? `Connected (${st.targetConnection?.enterpriseOne.user.userId})`
              : 'Not connected'
          }
          tone={connected ? 'success' : 'neutral'}
        />
      </div>
      {connected ? (
        <div mix={targetConnRow}>
          <span mix={[muted, metaLine]}>
            {`Compare and publish to: ${st.targetConnection?.aisBaseUrl}`}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={st.busy}
            onPress={() => {
              void disconnectTargetConnection(st).then(() => {
                st.plan = undefined
                onRender()
              })
            }}
          >
            Disconnect
          </Button>
        </div>
      ) : (
        <>
          <div mix={credGrid}>
            <TextField
              id="promo-target-user"
              label={`${profile.jdeEnvironment} username`}
              hint="Your EnterpriseOne user ID (for example, JDE)."
              value={st.targetUsername}
              onChange={(v) => {
                st.targetUsername = v
                onRender()
              }}
            />
            <TextField
              id="promo-target-pass"
              type="password"
              label="Password"
              hint="Session password only; never saved."
              value={st.targetPassword}
              onChange={(v) => {
                st.targetPassword = v
                onRender()
              }}
            />
          </div>
          <div mix={targetConnRow}>
            <TextField
              id="promo-target-role"
              label="Role"
              hint="EnterpriseOne role such as *ALL."
              value={st.targetRole}
              onChange={(v) => {
                st.targetRole = v
                onRender()
              }}
            />
            <Button
              size="sm"
              variant="secondary"
              disabled={st.busy}
              onPress={() =>
                void runConnectAndFetchDiff({
                  st,
                  spec,
                  fallbackE1: enterpriseOne,
                  trustManifest,
                  factory: targetClientFactory,
                  render: onRender,
                })
              }
            >
              Connect and compare versions
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

function renderSigningKeyPanel(st: WizardState, onRender: () => void): RemixNode {
  if (st.generatedSigningPublicKeyHex === '' && !st.generatedPrivateKeyVisible) {
    return null
  }
  const keyIdLabel = st.signingKeyId.trim() || '(enter a signing key ID)'
  return (
    <div mix={[card, signingKeyBox]}>
      {st.generatedPrivateKeyVisible
        ? renderDisclosure({
            open: st.custodianKey !== 'closed',
            label: 'I am the key custodian',
            onToggle: () => {
              st.custodianKey = st.custodianKey === 'closed' ? 'masked' : 'closed'
              onRender()
            },
            children: renderCustodianKey(st, onRender),
          })
        : null}
      <div mix={signingPublicKeyRow}>
        <span>{`Key ID: ${keyIdLabel}`}</span>
        <span id="promo-signing-public-key">{`Public key (configure on players): ${st.generatedSigningPublicKeyHex}`}</span>
      </div>
      {st.signingNotice ? <div mix={[muted, metaLine]}>{st.signingNotice}</div> : null}
    </div>
  )
}

function renderCustodianKey(st: WizardState, onRender: () => void): RemixNode {
  return (
    <>
      <Banner
        tone="warning"
        headline="Save this private key now"
        guidance="Studio keeps this private key in memory only, never saves it, and clears it after publishing."
      />
      <TextField
        id="promo-generated-private-key"
        label="Private signing key (copy or download now)"
        type={st.custodianKey === 'revealed' ? 'text' : 'password'}
        value={st.signingPrivateKeyHex}
        readOnly
      />
      <div mix={signingKeyActions}>
        <Button size="sm" variant="secondary" onPress={() => copySigningPrivateKey(st, onRender)}>
          Copy private key
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => downloadSigningPrivateKey(st, onRender)}
        >
          Download private key
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => {
            st.custodianKey = st.custodianKey === 'revealed' ? 'masked' : 'revealed'
            onRender()
          }}
        >
          {st.custodianKey === 'revealed' ? 'Hide private key' : 'Reveal private key'}
        </Button>
      </div>
    </>
  )
}

function renderSigningFields(
  st: WizardState,
  profile: EnvironmentProfile,
  onRender: () => void,
): RemixNode {
  const required = profile.requireSignature
  return (
    <div mix={fieldGrid}>
      <TextField
        id="promo-signing-key-id"
        label={required ? 'Signing key ID (required for production)' : 'Signing key ID (optional)'}
        hint="Key ID configured on Player for this signing key."
        value={st.signingKeyId}
        onChange={(value) => {
          st.signingKeyId = value
          if (st.generatedSigningPublicKeyHex !== '') {
            saveSigningPublicKey(value, st.generatedSigningPublicKeyHex)
          }
          onRender()
        }}
      />
      <TextField
        id="promo-signing-private-key"
        type="password"
        label={required ? 'Signing key (required for production)' : 'Signing key (optional)'}
        hint="Enter the 64-character hexadecimal private key. Studio clears it after publishing."
        value={st.signingPrivateKeyHex}
        onChange={(value) => {
          st.signingPrivateKeyHex = value
          st.generatedPrivateKeyVisible = false
          st.generatedSigningPublicKeyHex = ''
          onRender()
        }}
      />
      <div mix={advancedRow}>
        <Button
          size="sm"
          variant="secondary"
          disabled={st.busy}
          onPress={() => generateSigningKey(st, onRender)}
        >
          Generate signing key pair
        </Button>
      </div>
      {renderSigningKeyPanel(st, onRender)}
    </div>
  )
}

function renderPromotionFields(
  st: WizardState,
  spec: StackSpec,
  profile: EnvironmentProfile,
  onRender: () => void,
): RemixNode {
  const targets = resolveStackTargets(spec)
  const hasHandheld = targets.includes('android') || targets.includes('ios')
  return (
    <div mix={fieldGrid}>
      <div mix={credGrid}>
        <TextField
          id="promo-version"
          label="Release version"
          hint="Semantic version such as 1.0.0."
          value={st.version}
          onChange={(value) => {
            st.version = value
            onRender()
          }}
        />
        <TextField
          id="promo-ais-url"
          label={`${profile.label} AIS server URL (optional)`}
          hint="HTTPS AIS server URL, for example https://ais.example.com."
          value={profile.aisBaseUrl}
          onChange={(value) => {
            updateProfileUrl(st, value)
            onRender()
          }}
        />
      </div>
      <TextField
        id="promo-notes"
        label={profile.id === 'DV' ? 'Change notes (optional)' : 'Change notes (required)'}
        hint="Summary of changes for CNC and operations."
        value={st.releaseNotes}
        onChange={(value) => {
          st.releaseNotes = value
          onRender()
        }}
      />
      {profile.id === 'DV' ? null : (
        <Checkbox
          id="promo-cnc-review"
          label={`Peer / CNC review completed for ${profile.jdeEnvironment}`}
          checked={st.cncReviewed}
          onChange={setter(st, 'cncReviewed', onRender)}
        />
      )}
      {hasHandheld ? (
        <SelectField
          id="promo-ring"
          label="Handheld rollout"
          value={st.rolloutRing}
          options={[
            { value: 'canary', label: 'Small trial (10% of handhelds)' },
            { value: 'pilot', label: 'Pilot (25% of handhelds)' },
            { value: 'all', label: 'All handhelds (100%)' },
          ]}
          onChange={(val) => {
            st.rolloutRing = val === 'canary' || val === 'pilot' ? val : 'all'
            onRender()
          }}
        />
      ) : null}
      {profile.requireSignature ? (
        renderSigningFields(st, profile, onRender)
      ) : (
        <div mix={advancedRow}>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              st.advancedOpen = !st.advancedOpen
              onRender()
            }}
          >
            <Icon name={st.advancedOpen ? 'chevronDown' : 'chevronRight'} size={13} />
            {st.advancedOpen ? 'Hide signing key options' : 'Signing key options'}
          </Button>
          {st.advancedOpen ? (
            <div mix={advancedBox}>{renderSigningFields(st, profile, onRender)}</div>
          ) : null}
        </div>
      )}
    </div>
  )
}

function renderRollbackSection(st: WizardState, profile: EnvironmentProfile, onRender: () => void) {
  // The catalog can list a live app without a version; the plan found it, so it is published.
  const unversioned =
    st.previousSpec === undefined ? 'no published version' : 'published (unversioned)'
  const live = st.liveVersion ? `v${st.liveVersion}` : unversioned
  const target = st.rollbackVersion.trim()
  return (
    <div mix={[card, targetConnBox]}>
      <strong mix={metaLine}>{`Roll back ${profile.id}`}</strong>
      <span mix={[muted, metaLine]}>
        {`Currently live: ${st.liveVersion === undefined ? 'not read yet' : live}${target === '' ? '' : ` → restores v${target}`}`}
      </span>
      <div mix={credGrid}>
        <SuggestField
          id="promo-rollback-version"
          label="Version to restore"
          value={st.rollbackVersion}
          options={st.knownVersions}
          onChange={setter(st, 'rollbackVersion', onRender)}
        />
        <TextField
          id="promo-rollback-reason"
          label="Reason for rollback (required)"
          value={st.rollbackReason}
          onChange={setter(st, 'rollbackReason', onRender)}
        />
      </div>
      <span mix={rollbackRow}>
        <Button
          size="sm"
          variant="secondary"
          disabled={st.busy || st.reviewedEnvelope === undefined || !rollbackReady(st)}
          onPress={() => setter(st, 'rollbackConfirmOpen', onRender)(true)}
        >
          <Icon name="alert" size={13} color={color.danger} />
          {`Roll back ${profile.id}`}
        </Button>
        {st.reviewedEnvelope === undefined ? (
          <span mix={[muted, metaLine]}>Evaluate plan first to verify what is live</span>
        ) : null}
      </span>
    </div>
  )
}

function renderRollbackConfirmCard(options: {
  readonly st: WizardState
  readonly spec: StackSpec
  readonly profile: EnvironmentProfile
  readonly enterpriseOne: EnterpriseOne
  readonly trustManifest?: StackTrustManifest | undefined
  readonly onRender: () => void
}): RemixNode {
  const { st, spec, profile, enterpriseOne, trustManifest, onRender } = options
  if (!st.rollbackConfirmOpen) {
    return null
  }
  return (
    <div mix={[card, rollbackConfirmBox]}>
      <span mix={metaLine}>
        Confirm rollback of <strong>{spec.meta.title}</strong> in{' '}
        <strong>{profile.jdeEnvironment}</strong> to version {st.rollbackVersion.trim()}?
      </span>
      <div mix={footerGroup}>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => {
            st.rollbackConfirmOpen = false
            onRender()
          }}
        >
          Cancel
        </Button>
        <Button
          size="sm"
          variant="danger"
          disabled={st.busy || st.reviewedEnvelope === undefined || !rollbackReady(st)}
          onPress={() => {
            st.rollbackConfirmOpen = false
            void runPromoteRollback(st, spec, enterpriseOne, onRender, trustManifest)
          }}
        >
          Confirm rollback
        </Button>
      </div>
    </div>
  )
}

function renderGitHandoff(options: Parameters<typeof renderGitPrBox>[0]): RemixNode {
  const { st, spec, enterpriseOne, onRender } = options
  const children = (
    <>
      <div mix={footerGroup}>
        <Button
          size="sm"
          variant="ghost"
          disabled={st.busy}
          onPress={() => copyGitBundleToClipboard(st, spec, enterpriseOne, onRender)}
        >
          <Icon name="copy" size={13} />
          Copy Git JSON
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={st.busy}
          ariaExpanded={st.gitPrOpen}
          onPress={() => {
            st.gitPrOpen = !st.gitPrOpen
            onRender()
          }}
        >
          <Icon name={st.gitPrOpen ? 'chevronDown' : 'chevronRight'} size={13} />
          {st.gitPrOpen ? 'Hide pull request options' : 'Open pull request'}
        </Button>
      </div>
      {renderGitPrBox(options)}
    </>
  )
  const onToggle = () => setter(st, 'gitOpen', onRender)(!st.gitOpen)
  return renderDisclosure({ open: st.gitOpen, label: 'Advanced: Git handoff', onToggle, children })
}

function renderWizardFooter(options: {
  readonly st: WizardState
  readonly spec: StackSpec
  readonly profile: EnvironmentProfile
  readonly enterpriseOne: EnterpriseOne
  readonly trustManifest?: StackTrustManifest | undefined
  readonly onClose: () => void
  readonly onRender: () => void
}): RemixNode {
  const { st, spec, profile, enterpriseOne, trustManifest, onClose, onRender } = options
  const needsEvaluation = st.plan === undefined
  const needs = promotionNeeds(st, profile)
  return (
    <div mix={footerRow}>
      <div mix={footerGroup}>
        <Button size="sm" variant="secondary" disabled={st.busy} onPress={onClose}>
          Close
        </Button>
        <Button
          size="sm"
          variant={needsEvaluation ? 'primary' : 'secondary'}
          disabled={st.busy}
          onPress={() => void runEvaluatePlan(st, spec, enterpriseOne, onRender, trustManifest)}
        >
          Evaluate plan
        </Button>
        <span id="promo-needs" mix={[muted, metaLine]}>
          {needs}
        </span>
        <Button
          size="sm"
          variant={needsEvaluation ? 'secondary' : 'primary'}
          disabled={st.busy || needsEvaluation || needs !== ''}
          ariaDescribedBy="promo-needs"
          onPress={() => void runPromotePublish(st, spec, enterpriseOne, onRender, trustManifest)}
        >
          <Icon name="check" size={14} />
          {st.busy ? 'Working…' : `Promote to ${profile.id}`}
        </Button>
      </div>
    </div>
  )
}

function renderReplaceLiveBanner(st: WizardState, onRender: () => void) {
  return st.plan?.replacesLiveApp === undefined ? null : (
    <Banner
      tone="danger"
      headline={`This replaces live app ${st.plan.replacesLiveApp}`}
      action={
        <Checkbox
          id="promo-replace-live"
          label="I understand this replaces the live app"
          checked={st.replaceLiveAcknowledged}
          onChange={setter(st, 'replaceLiveAcknowledged', onRender)}
        />
      }
    />
  )
}

function createInitialWizardState(): WizardState {
  return {
    profiles: loadEnvironmentProfiles(),
    targetStage: 'PY',
    version: '1.0.0',
    releaseNotes: '',
    cncReviewed: false,
    replaceLiveAcknowledged: false,
    rollbackVersion: '',
    rollbackReason: '',
    liveVersion: undefined,
    knownVersions: [],
    custodianKey: 'closed',
    signingKeyId: '',
    signingPrivateKeyHex: '',
    generatedSigningPublicKeyHex: '',
    generatedPrivateKeyVisible: false,
    signingNotice: '',
    rolloutRing: 'pilot',
    targetUsername: '',
    targetPassword: '',
    targetRole: '*ALL',
    targetConnection: undefined,
    deferredDisconnectConn: undefined,
    previousSpec: undefined,
    previousSpecNote: undefined,
    reviewedLiveText: undefined,
    reviewedEnvelope: undefined,
    reviewedTargetStage: undefined,
    busy: false,
    activeOps: 0,
    activeWriteOps: 0,
    closed: false,
    connectGen: 0,
    opGen: 0,
    plan: undefined,
    drift: undefined,
    status: undefined,
    advancedOpen: false,
    rollbackConfirmOpen: false,
    gitOpen: false,
    gitPrOpen: false,
    gitProvider: 'github',
    gitApiBaseUrl: GIT_PROVIDER_PRESETS.github.defaultApiBaseUrl,
    gitRepository: '',
    gitBaseBranch: 'main',
    gitToken: '',
  }
}

export function PromotionWizardModal(handle: Handle<PromotionWizardModalProps>) {
  const st = createInitialWizardState()
  const render = () => {
    if (!st.closed) {
      requestRender(handle)
    }
  }
  const teardown = () => {
    st.closed = true
    st.opGen += 1
    st.connectGen += 1
    st.gitToken = ''
    st.targetPassword = ''
    resetSigningKeyMaterial(st)
    void disconnectTargetConnection(st)
  }
  handle.signal.addEventListener('abort', teardown, { once: true })
  const handleClose = () => {
    teardown()
    handle.props.onClose()
  }

  return () => {
    const { spec, enterpriseOne, trustManifest, targetClientFactory, openPullRequest } =
      handle.props
    const profile = activeProfileOf(st)
    const handheld = resolveStackTargets(spec).some((t) => t === 'android' || t === 'ios')
    return (
      <ModalDialog
        title={`Promote "${spec.meta.title}"`}
        subtitle="Evaluate the plan to check for issues before publishing to DV, PY, or PD."
        size="lg"
        onCancel={handleClose}
        footer={renderWizardFooter({
          st,
          spec,
          profile,
          enterpriseOne,
          trustManifest,
          onClose: handleClose,
          onRender: render,
        })}
      >
        <div mix={bodyGrid}>
          <SegmentedControl<EnvironmentStage>
            ariaLabel="Target JD Edwards environment"
            fullWidth
            value={st.targetStage}
            options={st.profiles.map((p) => ({
              value: p.id,
              label: `${p.id} (${p.jdeEnvironment})`,
              disabled: st.busy,
            }))}
            onChange={(next) => {
              if (st.busy || next === st.targetStage) {
                return
              }
              st.connectGen += 1
              st.opGen += 1
              st.targetStage = next
              st.rolloutRing = next === 'PD' ? 'canary' : 'all'
              st.plan = undefined
              st.rollbackConfirmOpen = false
              st.cncReviewed = false
              st.replaceLiveAcknowledged = false
              void disconnectTargetConnection(st)
              render()
            }}
          />
          {renderReviewRequiredBanner(st)}
          {renderJdeImpactBanner('E1STACKS_ORCH_PUBLISH', profile.jdeEnvironment)}
          {renderPromotionFields(st, spec, profile, render)}
          {renderTargetConnectionBox({
            st,
            profile,
            spec,
            enterpriseOne,
            trustManifest,
            targetClientFactory,
            onRender: render,
          })}
          {st.plan && st.drift
            ? renderPlanSummary(st.plan, st.drift, st.previousSpecNote, handheld)
            : null}
          {renderReplaceLiveBanner(st, render)}
          {renderRollbackSection(st, profile, render)}
          {renderRollbackConfirmCard({
            st,
            spec,
            profile,
            enterpriseOne,
            trustManifest,
            onRender: render,
          })}
          {st.status ? (
            <Banner
              tone={st.status.tone}
              headline={st.status.headline}
              guidance={st.status.guidance}
              action={
                st.status.details ? (
                  <details mix={statusDetails}>
                    <summary>
                      <Icon name="chevronRight" size={13} />
                      View details
                    </summary>
                    {st.status.details}
                  </details>
                ) : null
              }
            />
          ) : null}
          {renderGitHandoff({ st, spec, enterpriseOne, opener: openPullRequest, onRender: render })}
        </div>
      </ModalDialog>
    )
  }
}

const bodyGrid = css({ display: 'grid', gap: '12px', minWidth: 0 })
const fieldGrid = css({ display: 'grid', gap: '8px', minWidth: 0 })
const credGrid = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  alignItems: 'start',
  gap: '8px',
})
const targetConnBox = css({ padding: '10px 12px', display: 'grid', gap: '8px' })
const targetConnRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'flex-end',
  justifyContent: 'space-between',
  gap: '8px',
})
const planBox = css({ padding: '10px 12px', display: 'grid', gap: '6px' })
const planHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const blockerList = css({
  margin: 0,
  paddingLeft: '18px',
  fontSize: typeScale.sm,
  color: color.danger,
})
const diffList = css({
  margin: 0,
  padding: 0,
  listStyle: 'none',
  display: 'grid',
  gap: '4px',
  fontSize: typeScale.xs,
})
const diffItem = css({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
})
const metaLine = css({ fontSize: typeScale.xs })
const statusDetails = css({
  '& summary': { display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' },
  '& summary::-webkit-details-marker': { display: 'none' },
  '&[open] summary svg': { transform: 'rotate(90deg)' },
})
const advancedRow = css({ display: 'grid', gap: '8px', justifyItems: 'start' })
const suggestWrap = css({
  position: 'relative',
  display: 'block',
  // The input sits in its own cascade layer, so only `!important` reserves room for the chevron.
  '& input': { paddingRight: '28px !important' },
  // The native list arrow stays clickable under the chevron that stands in for it.
  '& input::-webkit-calendar-picker-indicator': { opacity: 0 },
})
const suggestCue = css({
  position: 'absolute',
  top: 0,
  bottom: 0,
  right: '9px',
  display: 'flex',
  alignItems: 'center',
  color: color.textSecondary,
  pointerEvents: 'none',
})
const advancedBox = css({
  width: '100%',
  boxSizing: 'border-box',
  display: 'grid',
  gap: '10px',
  padding: '10px 12px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const rollbackRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  paddingTop: '6px',
  borderTop: `1px solid ${color.border}`,
})
const signingKeyBox = css({
  display: 'grid',
  gap: '8px',
  padding: '10px 12px',
})
const signingKeyActions = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '6px',
  alignItems: 'center',
})
const signingPublicKeyRow = css({
  display: 'grid',
  gap: '4px',
  fontSize: typeScale.xs,
  overflowWrap: 'anywhere',
})
const rollbackConfirmBox = css({
  padding: '10px 12px',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  borderColor: color.danger,
  background: color.dangerRow,
})
const footerRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
  alignItems: 'center',
  justifyContent: 'flex-end',
  width: '100%',
})
const footerGroup = css({ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' })
