import { css, type Handle } from 'remix/component'

import type { EnterpriseOne, StackTrustManifest } from '@tamesystems/rondo-host'
import {
  buildCncRunbookMarkdown,
  buildSessionExecutionEnvelope,
  DEFAULT_STACK_CATALOG_CONFIG,
  diffStackSpecs,
  generateEd25519SigningKeyPair,
  hasLintErrors,
  isNonProductionJdeEnvironment,
  lintStackSpecForPublish,
  loadJdeStackRevision,
  resolveHostTrustPolicy,
  stackSignatureRequired,
  type DiffRiskLevel,
  type SessionExecutionEnvelope,
  type StackDiffSummary,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  color,
  Icon,
  ModalDialog,
  muted,
  requestRender,
  SelectField,
  StatusBadge,
  SwitchField,
  TextAreaField,
  TextField,
  type Tone,
  typeScale,
} from '@tamesystems/rondo-ui'

import { buildVersion } from './app-config.ts'
import {
  DIFF_KIND_BADGE,
  renderDisclosure,
  renderJdeImpactBanner,
  SuggestField,
} from './PromotionWizardModal.tsx'
import { publishStudioQuickStack } from './quick-publish.ts'
import { resolveStudioTrustPolicy, saveSigningPublicKey } from './signing-pins.ts'
import { resolveStudioCatalogJournal } from './studio-catalog-journal.ts'
import { listSnapshots, saveSnapshot } from './studio/snapshots.ts'

export interface PublishPlayerModalProps {
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly trustManifest?: StackTrustManifest | undefined
  readonly onClose: () => void
}

interface PublishBanner {
  readonly tone: Tone
  readonly headline: string
  readonly guidance: string
}

type PromotionEnvironment = 'JDV920' | 'JPY920' | 'JPD920'

function publishTone(status: 'success' | 'failure' | 'unknown'): Tone {
  if (status === 'success') {
    return 'success'
  }
  return status === 'failure' ? 'danger' : 'warning'
}

function riskBadgeProps(risk: DiffRiskLevel): {
  readonly tone: Tone
  readonly icon: 'check' | 'alert' | 'info'
  readonly label: string
} {
  if (risk === 'high') {
    return { tone: 'warning', icon: 'alert', label: 'High-impact change (writes JDE)' }
  }
  if (risk === 'medium') {
    return { tone: 'info', icon: 'info', label: 'Medium impact' }
  }
  return { tone: 'success', icon: 'check', label: 'Low-risk layout / read change' }
}

function renderPromotionDiffCard(diff: StackDiffSummary, baselineName: string) {
  const badge = riskBadgeProps(diff.highestRisk)
  return (
    <div mix={diffCard} aria-label="Changes in this release">
      <div mix={diffHeader}>
        <strong mix={diffTitle}>{`Compared with ${baselineName}`}</strong>
        <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
      </div>
      {diff.entries.length === 0 ? (
        <p mix={[muted, copy]}>No differences.</p>
      ) : (
        <ul mix={diffList}>
          {diff.entries.slice(0, 8).map((entry, idx) => (
            <li key={`${entry.category}-${entry.label}-${idx}`} mix={diffItem}>
              <span mix={diffKindTag}>
                <StatusBadge {...DIFF_KIND_BADGE[entry.kind]} />
              </span>
              {entry.risk === 'high' ? (
                <StatusBadge tone="warning" icon="alert" label="Writes JDE" />
              ) : null}
              <span mix={diffText}>
                <strong>{entry.label}</strong>
                {` — ${entry.detail}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function isPromotionEnv(value: string): value is PromotionEnvironment {
  return value === 'JDV920' || value === 'JPY920' || value === 'JPD920'
}

interface PromotionFormState {
  targetEnv: PromotionEnvironment
  publishStatus: 'published' | 'draft'
  category: string
  role: string
  roleOptions: readonly string[]
  version: string
  notes: string
  reviewerApproved: boolean
  signingKeyId: string
  signingPrivateKeyHex: string
  generatedSigningPublicKeyHex: string
  generatedPrivateKeyVisible: boolean
  signingNotice: string
  reviewedLiveText: string | null | undefined
  liveSpec: StackSpec | undefined
  reviewedEnvelope: SessionExecutionEnvelope | undefined
  reviewStatus: 'checking' | 'ready' | 'error'
  reviewMessage: string | undefined
  orchName: string
  advancedOpen: boolean
  publishing: boolean
  opGen: number
  banner: PublishBanner | undefined
}

function normalizeEnvironment(raw: string | undefined): string {
  return (raw ?? '').trim().toUpperCase()
}

function initialTargetEnvironment(enterpriseOne: EnterpriseOne): PromotionEnvironment {
  const env = normalizeEnvironment(enterpriseOne.user.environment)
  return isPromotionEnv(env) ? env : 'JDV920'
}

function clearSigningPrivateKey(st: PromotionFormState): void {
  st.signingPrivateKeyHex = ''
  st.generatedPrivateKeyVisible = false
  st.signingNotice = ''
}

function generateSigningKey(st: PromotionFormState, onRender: () => void): void {
  const pair = generateEd25519SigningKeyPair()
  st.signingPrivateKeyHex = pair.privateKeyHex
  st.generatedSigningPublicKeyHex = pair.publicKeyHex
  st.generatedPrivateKeyVisible = true
  st.signingNotice =
    'New signing key pair generated. Studio keeps the private key in memory only and clears it after publishing.'
  saveSigningPublicKey(st.signingKeyId, pair.publicKeyHex)
  onRender()
}

function isSigningMissing(st: PromotionFormState): boolean {
  return (
    stackSignatureRequired(st.targetEnv) &&
    (st.signingKeyId.trim() === '' || st.signingPrivateKeyHex.trim() === '')
  )
}

function renderPromotionSigningFields(
  st: PromotionFormState,
  signingRequired: boolean,
  onRender: () => void,
) {
  return (
    <>
      <div mix={twoColGrid}>
        <TextField
          id="publish-signing-key-id"
          label={
            signingRequired
              ? 'Ed25519 signing key ID (Required)'
              : 'Ed25519 signing key ID (Optional)'
          }
          hint="Key ID configured on players for this Ed25519 public key."
          value={st.signingKeyId}
          onChange={(v) => {
            st.signingKeyId = v
            if (st.generatedSigningPublicKeyHex !== '') {
              saveSigningPublicKey(v, st.generatedSigningPublicKeyHex)
            }
            onRender()
          }}
        />
        <TextField
          id="publish-signing-private-key"
          type="password"
          label={
            signingRequired
              ? 'Ed25519 signing private key (Required)'
              : 'Ed25519 signing private key (Optional)'
          }
          hint="64-character hex seed. Kept in memory only and cleared after publishing."
          value={st.signingPrivateKeyHex}
          onChange={(v) => {
            st.signingPrivateKeyHex = v
            st.generatedPrivateKeyVisible = false
            st.generatedSigningPublicKeyHex = ''
            onRender()
          }}
        />
      </div>
      <div>
        <Button
          size="sm"
          variant="secondary"
          disabled={st.publishing}
          onPress={() => generateSigningKey(st, onRender)}
        >
          Generate signing key pair
        </Button>
        {st.generatedSigningPublicKeyHex !== '' ? (
          <p
            mix={[muted, copy]}
          >{`Public key (configure on players): ${st.generatedSigningPublicKeyHex}`}</p>
        ) : null}
        {st.signingNotice ? <p mix={[muted, copy]}>{st.signingNotice}</p> : null}
      </div>
    </>
  )
}

function renderPromotionFields(options: {
  readonly st: PromotionFormState
  readonly requiresGovernance: boolean
  readonly onRender: () => void
  readonly onTargetEnvChange: (env: PromotionEnvironment) => void
}) {
  const { st, requiresGovernance, onRender, onTargetEnvChange } = options
  const signingRequired = stackSignatureRequired(st.targetEnv)
  return (
    <>
      <div mix={twoColGrid}>
        <SelectField
          id="publish-env"
          label="Target EnterpriseOne environment"
          value={st.targetEnv}
          options={[
            { value: 'JDV920', label: 'JDV920 — Development' },
            { value: 'JPY920', label: 'JPY920 — Prototype / UAT' },
            { value: 'JPD920', label: 'JPD920 — Production' },
          ]}
          onChange={(v) => {
            if (isPromotionEnv(v)) {
              onTargetEnvChange(v)
            }
          }}
        />
        <TextField
          id="publish-version"
          label="Release version"
          hint="Semantic version such as 1.2.0; each release is stored in JDE under its own version."
          value={st.version}
          onChange={(v) => {
            st.version = v
            onRender()
          }}
        />
        <TextField
          id="publish-category"
          label="Catalog category"
          hint="For example: Sales, Finance, or Inventory."
          value={st.category}
          onChange={(v) => {
            st.category = v
            onRender()
          }}
        />
      </div>
      <div mix={twoColGrid}>
        <SelectField
          id="publish-status"
          label="Catalog visibility"
          value={st.publishStatus}
          options={[
            { value: 'published', label: 'Published (visible to authorized operators)' },
            { value: 'draft', label: 'Shared Draft (team sync in E1 catalog only)' },
          ]}
          onChange={(v) => {
            st.publishStatus = v === 'draft' ? 'draft' : 'published'
            onRender()
          }}
        />
        <SuggestField
          id="publish-role"
          label="Target EnterpriseOne role"
          hint="Name the EnterpriseOne role (F95921) that may run this app, such as CREDIT_MGR. Apps that write to JDE do not default to *ALL."
          value={st.role}
          options={st.roleOptions}
          onChange={(v) => {
            st.role = v
            onRender()
          }}
        />
      </div>
      <TextAreaField
        id="publish-notes"
        label={
          requiresGovernance
            ? 'Change notes (required for PY/PD or JDE write changes)'
            : 'Change notes (optional)'
        }
        hint="Describe what changed and which JD Edwards test orders were verified."
        value={st.notes}
        rows={2}
        onChange={(v) => {
          st.notes = v
          onRender()
        }}
      />
      {st.targetEnv !== 'JDV920' ? (
        <SwitchField
          id="publish-cnc-signoff"
          label={`Peer / CNC review completed for ${st.targetEnv}`}
          hint="Required before promoting into Prototype or Production."
          checked={st.reviewerApproved}
          onChange={(checked) => {
            st.reviewerApproved = checked
            onRender()
          }}
        />
      ) : null}
      {renderPromotionSigningFields(st, signingRequired, onRender)}
      {renderDisclosure({
        open: st.advancedOpen,
        label: 'Advanced: orchestration settings',
        onToggle: () => {
          st.advancedOpen = !st.advancedOpen
          onRender()
        },
        children: (
          <TextField
            id="publish-orch"
            label="Publish orchestration name"
            value={st.orchName}
            onChange={(v) => {
              st.orchName = v
              onRender()
            }}
          />
        ),
      })}
    </>
  )
}

function executePromotion(
  st: PromotionFormState,
  spec: StackSpec,
  enterpriseOne: EnterpriseOne,
  onRender: () => void,
  trustManifest?: StackTrustManifest,
): void {
  if (st.publishing) {
    return
  }
  const reviewedLiveText = st.reviewedLiveText
  const reviewedEnvelope = st.reviewedEnvelope
  if (reviewedLiveText === undefined || reviewedEnvelope === undefined) {
    st.banner = {
      tone: 'danger',
      headline: 'Live app not reviewed',
      guidance:
        'Review the live app before publishing. Quick Publish will not send anything to JD Edwards until the live revision has been reviewed.',
    }
    onRender()
    return
  }
  const journal = resolveStudioCatalogJournal()
  if (!journal.ok) {
    st.banner = {
      tone: 'danger',
      headline: 'Durable storage unavailable',
      guidance: journal.message,
    }
    onRender()
    return
  }
  const opGen = ++st.opGen
  st.publishing = true
  st.banner = undefined
  onRender()
  const targetEnv = st.targetEnv
  void publishStudioQuickStack({
    spec,
    enterpriseOne,
    targetEnv,
    publishStatus: st.publishStatus,
    category: st.category,
    role: st.role,
    version: st.version,
    notes: st.notes,
    orchName: st.orchName,
    signingKeyId: st.signingKeyId,
    signingPrivateKeyHex: st.signingPrivateKeyHex,
    reviewedLiveText,
    reviewedEnvelope,
    journalStore: journal.store,
    admit: () => st.opGen === opGen,
    ...(trustManifest !== undefined ? { trustManifest } : {}),
  })
    .then((res) => {
      if (st.opGen !== opGen) {
        return
      }
      st.publishing = false
      clearSigningPrivateKey(st)
      if (res.status === 'success') {
        const snapPrefix = st.publishStatus === 'draft' ? 'Shared draft' : 'Promoted'
        saveSnapshot(spec, `${snapPrefix} to ${targetEnv}`)
      }
      st.banner = {
        tone: publishTone(res.status),
        headline:
          res.status === 'success'
            ? `${st.publishStatus === 'draft' ? 'Saved shared draft' : 'Promoted'} "${spec.meta.title}" to ${targetEnv}`
            : 'EnterpriseOne publish needs attention',
        guidance: res.message,
      }
      onRender()
    })
    .catch((caught: unknown) => {
      if (st.opGen !== opGen) {
        return
      }
      st.publishing = false
      clearSigningPrivateKey(st)
      st.banner = {
        tone: 'danger',
        headline: 'Could not publish Stack',
        guidance: caught instanceof Error ? caught.message : String(caught),
      }
      onRender()
    })
}

function missingGovernanceNotes(st: PromotionFormState, requiresGovernance: boolean): boolean {
  return requiresGovernance && st.notes.trim() === ''
}

function missingSignoff(st: PromotionFormState): boolean {
  return st.publishStatus === 'published' && st.targetEnv !== 'JDV920' && !st.reviewerApproved
}

function reviewUnavailable(st: PromotionFormState): boolean {
  return (
    st.reviewStatus !== 'ready' ||
    st.reviewedLiveText === undefined ||
    st.reviewedEnvelope === undefined
  )
}

function publishNeeds(
  st: PromotionFormState,
  blocked: boolean,
  requiresGovernance: boolean,
): string {
  const needs = [
    blocked ? 'preflight fixes' : '',
    missingGovernanceNotes(st, requiresGovernance) ? 'change notes' : '',
    missingSignoff(st) ? 'CNC review' : '',
    st.version.trim() === '' ? 'release version' : '',
    st.role.trim() === '' ? 'target role' : '',
    isSigningMissing(st) ? 'signing key' : '',
    reviewUnavailable(st) ? 'live app review' : '',
  ].filter((need) => need !== '')
  return needs.length > 0 ? `Needs: ${needs.join(', ')}` : ''
}

function renderPublishFooter(options: {
  readonly spec: StackSpec
  readonly st: PromotionFormState
  readonly copiedRunbook: boolean
  readonly needs: string
  readonly disableSubmit: boolean
  readonly submitLabel: string
  readonly onCopyRunbook: () => void
  readonly onClose: () => void
  readonly onSubmit: () => void
}) {
  const { st, copiedRunbook, disableSubmit, submitLabel, onCopyRunbook, onClose, onSubmit } =
    options
  return (
    <>
      <div mix={copyActions}>
        <Button size="sm" variant="ghost" onPress={onCopyRunbook}>
          <Icon name={copiedRunbook ? 'check' : 'copy'} size={14} />
          <span>{copiedRunbook ? 'Copied CNC review sheet' : 'Copy CNC review sheet'}</span>
        </Button>
      </div>
      <div mix={submitActions}>
        <span id="publish-needs" mix={[muted, copy]}>
          {options.needs}
        </span>
        <Button size="sm" variant="secondary" onPress={onClose}>
          Close
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={disableSubmit}
          ariaDescribedBy="publish-needs"
          loading={st.publishing}
          onPress={onSubmit}
        >
          <Icon name="cloudUpload" size={14} />
          {st.publishing ? `Saving to ${st.targetEnv}…` : submitLabel}
        </Button>
      </div>
    </>
  )
}

function renderReviewMismatchBanner(st: PromotionFormState) {
  if (!st.reviewMessage) {
    return null
  }
  return (
    <Banner
      tone="danger"
      headline="Target destination does not match connected session"
      guidance={st.reviewMessage}
    />
  )
}

function renderReviewRequiredBanner(st: PromotionFormState) {
  if (st.reviewedEnvelope !== undefined) {
    return null
  }
  return (
    <Banner
      tone="warning"
      headline="Review the live Stack before publishing"
      guidance="Quick Publish waits for the live app review to finish and will not send anything to JD Edwards until it has been reviewed."
    />
  )
}

function renderBlockedBanner(blocked: boolean, errorCount: number) {
  if (!blocked) {
    return null
  }
  const noun = errorCount === 1 ? 'error' : 'errors'
  return (
    <Banner
      tone="danger"
      headline={`Fix ${errorCount} preflight ${noun} before promoting`}
      guidance="Open the Preflight checklist in Design mode to resolve all errors."
    />
  )
}

function renderVersionRequiredBanner(st: PromotionFormState) {
  if (st.version.trim() !== '') {
    return null
  }
  return (
    <Banner
      tone="warning"
      headline="Release version required"
      guidance="Enter a unique release version such as 1.2.0 so releases do not overwrite each other in JDE."
    />
  )
}

function renderSigningRequiredBanner(st: PromotionFormState) {
  if (!isSigningMissing(st)) {
    return null
  }
  return (
    <Banner
      tone="warning"
      headline="Signing key required"
      guidance={`${st.targetEnv} requires an Ed25519 signing key ID and private key before publishing.`}
    />
  )
}

function renderOperationBanner(st: PromotionFormState) {
  if (!st.banner) {
    return null
  }
  return (
    <Banner tone={st.banner.tone} headline={st.banner.headline} guidance={st.banner.guidance} />
  )
}

function renderPublishDialogBody(options: {
  readonly st: PromotionFormState
  readonly diff: StackDiffSummary
  readonly baselineName: string
  readonly blocked: boolean
  readonly errorCount: number
  readonly requiresGovernance: boolean
  readonly onRender: () => void
  readonly onTargetEnvChange: (env: PromotionEnvironment) => void
}) {
  const { st, diff, baselineName, blocked, errorCount, requiresGovernance } = options
  return (
    <div mix={bodyGrid}>
      <p mix={[muted, copy]}>
        {`Review what this release changes in JD Edwards before promoting it (JDV920 → JPY920 → JPD920). A local snapshot is saved in this browser on publish.`}
      </p>
      {renderJdeImpactBanner(st.orchName, st.targetEnv)}
      {renderReviewMismatchBanner(st)}
      {renderReviewRequiredBanner(st)}
      {renderBlockedBanner(blocked, errorCount)}
      {renderVersionRequiredBanner(st)}
      {renderSigningRequiredBanner(st)}
      {renderOperationBanner(st)}
      {renderPromotionDiffCard(diff, baselineName)}
      {renderPromotionFields({
        st,
        requiresGovernance,
        onRender: options.onRender,
        onTargetEnvChange: options.onTargetEnvChange,
      })}
    </div>
  )
}

function startPublishLiveReview(options: {
  readonly st: PromotionFormState
  readonly props: PublishPlayerModalProps
  readonly isCurrent: () => boolean
  readonly onRender: () => void
}): void {
  const { st, props, isCurrent, onRender } = options
  const { spec, enterpriseOne, trustManifest } = props
  st.reviewStatus = 'checking'
  st.reviewMessage = undefined
  st.reviewedLiveText = undefined
  st.reviewedEnvelope = undefined
  const actualEnv = normalizeEnvironment(enterpriseOne.user.environment)
  if (actualEnv !== st.targetEnv) {
    st.reviewStatus = 'error'
    st.reviewMessage = `Connected environment is ${actualEnv || 'unknown'}, which does not match selected target ${st.targetEnv}. Select ${actualEnv || 'the connected environment'} or reconnect to the intended environment before publishing. Nothing was sent to JD Edwards.`
    onRender()
    return
  }
  const trustPolicy = resolveStudioTrustPolicy(st.targetEnv, {
    trustManifest,
    signingKeyId: st.signingKeyId,
    signingPrivateKeyHex: st.signingPrivateKeyHex,
    generatedPublicKeyHex: st.generatedSigningPublicKeyHex,
    allowSelfDerivedPin: isNonProductionJdeEnvironment(st.targetEnv),
  })
  if (!trustPolicy.ok) {
    st.reviewStatus = 'error'
    st.reviewMessage = `${trustPolicy.error} Nothing was sent to JD Edwards.`
    onRender()
    return
  }
  void loadJdeStackRevision(enterpriseOne.client, spec.meta.id, DEFAULT_STACK_CATALOG_CONFIG, {
    ...resolveHostTrustPolicy(st.targetEnv),
    ...trustPolicy.verifyOptions,
    environment: st.targetEnv,
    ...(isNonProductionJdeEnvironment(st.targetEnv) ? { requireSignature: false } : {}),
  })
    .then((revision) => {
      if (!isCurrent()) {
        return
      }
      st.reviewedLiveText = revision.rawText
      st.liveSpec = revision.spec
      st.reviewedEnvelope = buildSessionExecutionEnvelope({
        spec,
        enterpriseOne,
        environment: st.targetEnv,
      })
      st.reviewStatus = 'ready'
      onRender()
    })
    .catch((caught: unknown) => {
      if (!isCurrent()) {
        return
      }
      st.reviewStatus = 'error'
      st.reviewMessage = `Could not read the live app before publishing: ${caught instanceof Error ? caught.message : String(caught)}`
      onRender()
    })
}

/** Mode A governance & promotion dialog: diffs against baseline, enforces CNC sign-off for PY/PD, and publishes to E1 Player. */
export function PublishPlayerModal(handle: Handle<PublishPlayerModalProps>) {
  const st: PromotionFormState = {
    targetEnv: initialTargetEnvironment(handle.props.enterpriseOne),
    publishStatus: 'published',
    category: 'Operations',
    role: Object.values(handle.props.spec.orchestrations).some((b) => b.mode === 'mutation')
      ? ''
      : '*ALL',
    roleOptions: handle.props.enterpriseOne.user.roles ?? [],
    version: '1.0.0',
    notes: '',
    reviewerApproved: false,
    signingKeyId: '',
    signingPrivateKeyHex: '',
    generatedSigningPublicKeyHex: '',
    generatedPrivateKeyVisible: false,
    signingNotice: '',
    reviewedLiveText: undefined,
    liveSpec: undefined,
    reviewedEnvelope: undefined,
    reviewStatus: 'checking',
    reviewMessage: undefined,
    orchName: DEFAULT_STACK_CATALOG_CONFIG.publishOrchestration ?? 'E1STACKS_ORCH_PUBLISH',
    advancedOpen: false,
    publishing: false,
    opGen: 0,
    banner: undefined,
  }
  const onRender = () => requestRender(handle)
  let reviewGen = 0

  const loadLiveReview = () => {
    const gen = ++reviewGen
    startPublishLiveReview({
      st,
      props: handle.props,
      isCurrent: () => gen === reviewGen && !handle.signal.aborted,
      onRender,
    })
  }
  handle.queueTask(() => loadLiveReview())

  let copiedRunbook = false
  return () => {
    const { spec, enterpriseOne, onClose } = handle.props
    const findings = lintStackSpecForPublish(spec)
    const blocked = hasLintErrors(findings)
    const errorCount = findings.filter((f) => f.severity === 'error').length
    const baseline = listSnapshots(spec.meta.id)[0]
    const live = st.reviewStatus === 'ready'
    const diff = diffStackSpecs(live ? st.liveSpec : baseline?.spec, spec)
    const liveName = st.liveSpec
      ? `the live ${st.targetEnv} revision`
      : `nothing published to ${st.targetEnv} (first release)`
    const localName = `local snapshot ${baseline ? `"${baseline.name}"` : '(none saved)'} (not JDE)`
    const requiresGovernance =
      st.publishStatus === 'published' && (st.targetEnv !== 'JDV920' || diff.mutationChanges > 0)
    const needs = publishNeeds(st, blocked, requiresGovernance)
    const disableSubmit = st.publishing || needs !== ''
    const submitLabel =
      st.publishStatus === 'draft'
        ? `Save shared draft (${st.targetEnv})`
        : `Publish to ${st.targetEnv}`

    return (
      <ModalDialog
        title="Publish to Rondo Player"
        size="lg"
        onCancel={onClose}
        footer={renderPublishFooter({
          spec,
          st,
          copiedRunbook,
          needs,
          disableSubmit,
          submitLabel,
          onCopyRunbook: () => {
            void navigator.clipboard
              ?.writeText(buildCncRunbookMarkdown(spec, buildVersion))
              .catch(() => undefined)
            copiedRunbook = true
            onRender()
          },
          onClose,
          onSubmit: () => {
            if (!disableSubmit) {
              executePromotion(st, spec, enterpriseOne, onRender, handle.props.trustManifest)
            }
          },
        })}
      >
        {renderPublishDialogBody({
          st,
          diff,
          baselineName: live ? liveName : localName,
          blocked,
          errorCount,
          requiresGovernance,
          onRender,
          onTargetEnvChange: (env) => {
            st.targetEnv = env
            st.banner = undefined
            onRender()
            loadLiveReview()
          },
        })}
      </ModalDialog>
    )
  }
}

const copyActions = css({
  display: 'flex',
  flexWrap: 'wrap',
  marginRight: 'auto',
  gap: '4px',
  '& span': { fontSize: typeScale.xs },
})
const submitActions = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' })
const bodyGrid = css({ display: 'grid', gap: '10px', minWidth: 0 })
const twoColGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
  alignItems: 'end',
  // Share label, control and hint tracks so uneven hints don't move the inputs.
  '& > div': { gridRow: 'span 3', gridTemplateRows: 'subgrid' },
  '& label': { alignSelf: 'end' },
  gap: '10px',
})
const copy = css({ margin: 0, fontSize: typeScale.xs, lineHeight: 1.45 })
const diffCard = css({
  display: 'grid',
  gap: '8px',
  padding: '10px 12px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const diffHeader = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const diffTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const diffList = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gap: '4px',
  maxHeight: '240px',
  overflowY: 'auto',
})
const diffItem = css({
  display: 'flex',
  alignItems: 'baseline',
  gap: '6px',
  fontSize: typeScale.xs,
  lineHeight: 1.4,
})
const diffKindTag = css({
  flexShrink: 0,
  minWidth: '76px',
})
const diffText = css({ color: color.text, minWidth: 0 })
