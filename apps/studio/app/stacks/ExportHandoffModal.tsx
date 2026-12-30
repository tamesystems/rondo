import { css, type Handle, type RemixNode } from 'remix/component'

import type { StackTrustManifest } from '@tamesystems/rondo-host'
import {
  bakeIgnitionProjectBrowserZip,
  defaultIgnitionProjectName,
} from '@tamesystems/rondo-packager/ignition'
import {
  buildCncRunbookMarkdown,
  buildOmwTransferManifest,
  resolveStackTargets,
  STACK_TARGET_DESCRIPTORS,
  type LintFinding,
  type StackSpec,
  type StackTarget,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  Checkbox,
  color,
  font,
  Icon,
  ModalDialog,
  muted,
  requestRender,
  SegmentedControl,
  SelectField,
  StatusBadge,
  TextField,
  typeScale,
} from '@tamesystems/rondo-ui'

import {
  bakeAndroidProjectBrowserZip,
  buildAndroidExportCommands,
  defaultAndroidPackageForStack,
  inspectAndroidExportReadiness,
  type AndroidExportConfig,
  type StudioAndroidScannerPreset,
} from './android-export.ts'
import { buildVersion } from './app-config.ts'
import {
  loadSigningPublicKey,
  resolveTrustManifestFields,
  type TrustPinFields,
} from './signing-pins.ts'

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

function downloadOmwManifest(spec: StackSpec): void {
  const manifest = buildOmwTransferManifest(spec, buildVersion)
  downloadBlob(
    new Blob([`${JSON.stringify(manifest, null, 2)}\n`], { type: 'application/json' }),
    `${spec.meta.id}-omw-manifest.json`,
  )
}

export interface ExportHandoffResult {
  readonly kind: 'zip' | 'json'
  readonly filename: string
  readonly byteLength: number
  readonly files: readonly string[]
  readonly warnings: readonly LintFinding[]
}

export interface ExportHandoffModalProps {
  readonly spec: StackSpec
  readonly result?: ExportHandoffResult | undefined
  readonly warnings?: readonly LintFinding[] | undefined
  readonly busy?: boolean | undefined
  readonly onEnableTarget?: ((target: StackTarget) => void) | undefined
  readonly onRedownloadZip: (trustManifest?: StackTrustManifest) => void
  readonly onDownloadJson: () => void
  readonly onClose: () => void
}

const UPLOAD_STEPS: readonly { readonly title: string; readonly detail: string }[] = [
  {
    title: 'Open OMW Web (P98220W)',
    detail:
      'In JD Edwards EnterpriseOne, open OMW Web (P98220W) and choose the Classic Page you are releasing.',
  },
  {
    title: 'Upload the exported Classic Page zip',
    detail: 'Click Upload HTML Content and choose the downloaded .zip file.',
  },
  {
    title: 'Save as a User Defined Object (UDO)',
    detail:
      'Confirm home.html is detected as the entry page, then save with a clear Classic Page name.',
  },
  {
    title: 'Request approval and assign role security',
    detail:
      'Approve the UDO in UDO administration (P98220U), then grant View Security (F00950W) to the EnterpriseOne roles who should open this page.',
  },
]

const SCANNER_OPTIONS: readonly {
  readonly value: StudioAndroidScannerPreset
  readonly label: string
}[] = [
  { value: 'keyboard-wedge', label: 'Hardware keyboard wedge (Zebra / Honeywell default)' },
  { value: 'zebra-datawedge', label: 'Zebra DataWedge intent' },
  { value: 'honeywell-intent', label: 'Honeywell scan-to-intent' },
  { value: 'camera', label: 'Camera barcode fallback' },
]

function isScannerPreset(value: string): value is StudioAndroidScannerPreset {
  return (
    value === 'keyboard-wedge' ||
    value === 'zebra-datawedge' ||
    value === 'honeywell-intent' ||
    value === 'camera'
  )
}

function formatKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} kB`
}

function renderExportBanner(result: ExportHandoffResult | undefined) {
  if (result === undefined) {
    return null
  }
  if (result.kind === 'zip') {
    return (
      <Banner
        tone="success"
        headline={`Exported ${result.filename}`}
        guidance={`Verified Oracle Classic Page archive (${result.files.length} files, ${formatKb(result.byteLength)}).`}
      />
    )
  }
  return (
    <Banner
      tone="info"
      headline={`Saved ${result.filename}`}
      guidance={`Exported editable Stack JSON (${formatKb(result.byteLength)}). Open Developer handoff below for the CLI bake command, or export from a built Classic Page for a .zip archive.`}
    />
  )
}

const TARGET_FRIENDLY_NAMES: Readonly<Record<StackTarget, string>> = {
  e1: 'Classic Page',
  android: STACK_TARGET_DESCRIPTORS.android.shortLabel,
  ios: STACK_TARGET_DESCRIPTORS.ios.shortLabel,
  ignition: STACK_TARGET_DESCRIPTORS.ignition.shortLabel,
}

function formatFriendlyTargets(spec: StackSpec): string {
  return resolveStackTargets(spec)
    .map((t) => TARGET_FRIENDLY_NAMES[t])
    .join(', ')
}

function renderSummaryStrip(spec: StackSpec, warnings: readonly LintFinding[]) {
  const orchCount = Object.keys(spec.orchestrations).length
  const hasWrites = Object.values(spec.orchestrations).some((b) => b.mode === 'mutation')
  const cardNoun = spec.cards.length === 1 ? 'card' : 'cards'
  const orchNoun = orchCount === 1 ? 'orchestration' : 'orchestrations'
  const warnCount = warnings.length
  const badgeLabel =
    warnCount > 0 ? `${warnCount} ${warnCount === 1 ? 'warning' : 'warnings'}` : 'Checks passed'

  return (
    <div mix={summaryStrip}>
      <div mix={summaryMain}>
        <strong mix={summaryTitle}>{spec.meta.title}</strong>
        <span mix={[muted, summaryMeta]}>
          {`${spec.cards.length} ${cardNoun} · ${orchCount} ${orchNoun} · ${hasWrites ? 'Read + Write' : 'Read-only'} · Targets: ${formatFriendlyTargets(spec)}`}
        </span>
      </div>
      <StatusBadge
        tone={warnCount > 0 ? 'warning' : 'success'}
        icon={warnCount > 0 ? 'alert' : 'check'}
        label={badgeLabel}
      />
    </div>
  )
}

function resolveClassicExportLabel(busy: boolean, result: ExportHandoffResult | undefined): string {
  if (busy) {
    return 'Preparing Classic Page…'
  }
  if (result === undefined) {
    return 'Download Classic Page'
  }
  return result.kind === 'zip'
    ? 'Download Classic Page (.zip) again'
    : 'Download app JSON again (bake with CLI)'
}

function renderClassicPostExportDetails(
  result: ExportHandoffResult | undefined,
  warnings: readonly LintFinding[],
) {
  return (
    <>
      {warnings.length > 0 ? (
        <div mix={warnBox}>
          <span mix={sectionHeading}>Warnings to keep in mind</span>
          <ul mix={warnList}>
            {warnings.slice(0, 4).map((w, idx) => (
              <li key={`${w.code}-${idx}`} mix={warnItem}>
                {w.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {result && result.files.length > 0 ? (
        <div mix={filesBox}>
          <span mix={sectionHeading}>{`Archive contents (${result.files.length} files)`}</span>
          <div mix={fileChips}>
            {result.files.map((file) => (
              <code key={file} mix={fileChip}>
                {file}
              </code>
            ))}
          </div>
        </div>
      ) : null}

      {result?.kind === 'zip' ? (
        <div mix={stepsSection}>
          <span mix={sectionHeading}>How to upload to JD Edwards EnterpriseOne</span>
          <ol mix={stepsList}>
            {UPLOAD_STEPS.map((step, index) => (
              <li key={step.title} mix={stepRow}>
                <span mix={stepNum}>{index + 1}</span>
                <div mix={stepCopy}>
                  <strong mix={stepTitle}>{step.title}</strong>
                  <span mix={[muted, stepDetail]}>{step.detail}</span>
                </div>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </>
  )
}

const RELEASE_RECORD_PREFIX = 'rondo.modeBRelease.'

interface ModeBReleaseRecord {
  readonly udoName: string
  readonly targetEnv: string
  readonly uploadedP982400: boolean
  readonly sharedP98220U: boolean
  readonly viewSecurityGranted: boolean
  readonly roleSmokePassed: boolean
  readonly lastArtifact?: string | undefined
  readonly updatedAt?: string | undefined
}

const TARGET_ENV_OPTIONS = [
  { value: 'JDV920', label: 'JDV920 (Development)' },
  { value: 'JPY920', label: 'JPY920 (Prototype)' },
  { value: 'JPD920', label: 'JPD920 (Production)' },
] as const

function defaultReleaseRecord(spec: StackSpec): ModeBReleaseRecord {
  const cleanId = spec.meta.id.replace(/[^a-zA-Z0-9_]/g, '_').toUpperCase()
  return {
    udoName: `E1P_${cleanId.slice(0, 24)}`,
    targetEnv: 'JDV920',
    uploadedP982400: false,
    sharedP98220U: false,
    viewSecurityGranted: false,
    roleSmokePassed: false,
  }
}

function loadReleaseRecord(spec: StackSpec): ModeBReleaseRecord {
  const fallback = defaultReleaseRecord(spec)
  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback
  }
  try {
    const raw = window.localStorage.getItem(`${RELEASE_RECORD_PREFIX}${spec.meta.id}`)
    if (!raw) {
      return fallback
    }
    const parsed = JSON.parse(raw) as Partial<ModeBReleaseRecord>
    return {
      udoName: typeof parsed.udoName === 'string' ? parsed.udoName : fallback.udoName,
      targetEnv: typeof parsed.targetEnv === 'string' ? parsed.targetEnv : fallback.targetEnv,
      uploadedP982400: Boolean(parsed.uploadedP982400),
      sharedP98220U: Boolean(parsed.sharedP98220U),
      viewSecurityGranted: Boolean(parsed.viewSecurityGranted),
      roleSmokePassed: Boolean(parsed.roleSmokePassed),
      lastArtifact: typeof parsed.lastArtifact === 'string' ? parsed.lastArtifact : undefined,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
    }
  } catch {
    return fallback
  }
}

function saveReleaseRecord(specId: string, record: ModeBReleaseRecord): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return
  }
  try {
    window.localStorage.setItem(`${RELEASE_RECORD_PREFIX}${specId}`, JSON.stringify(record))
  } catch {
    // Storage quota or restricted iframe — ignore gracefully.
  }
}

function countVerifiedReleaseChecks(rec: ModeBReleaseRecord): number {
  return [
    rec.uploadedP982400,
    rec.sharedP98220U,
    rec.viewSecurityGranted,
    rec.roleSmokePassed,
  ].filter(Boolean).length
}

function resolveReleaseTone(done: number): 'success' | 'info' | 'neutral' {
  if (done === 4) {
    return 'success'
  }
  return done > 0 ? 'info' : 'neutral'
}

function renderModeBReleaseRecord(options: {
  readonly record: ModeBReleaseRecord
  readonly onChange: (patch: Partial<ModeBReleaseRecord>) => void
}) {
  const { record, onChange } = options
  const done = countVerifiedReleaseChecks(record)
  const tone = resolveReleaseTone(done)
  return (
    <div mix={runbookBox}>
      <div mix={runbookTop}>
        <span mix={sectionHeading}>Classic Page release and UDO verification record</span>
        <StatusBadge
          tone={tone}
          icon={done === 4 ? 'check' : 'info'}
          label={`${done}/4 steps verified`}
        />
      </div>
      <div mix={releaseMetaRow}>
        <TextField
          id="export-udo-name"
          label="Classic Page UDO name"
          value={record.udoName}
          placeholder="E1P_LOT_EXPIRATIONS"
          onChange={(udoName) => onChange({ udoName })}
        />
        <SelectField
          id="export-target-env"
          label="Target E1 environment"
          value={record.targetEnv}
          options={TARGET_ENV_OPTIONS}
          onChange={(targetEnv) => onChange({ targetEnv })}
        />
      </div>
      <div mix={releaseChecks}>
        <Checkbox
          id="rel-p982400"
          label="Uploaded .zip in OMW Web (P98220W) and verified the home.html entry"
          checked={record.uploadedP982400}
          onChange={(uploadedP982400) => onChange({ uploadedP982400 })}
        />
        <Checkbox
          id="rel-p98220u"
          label="Requested approval and shared the UDO in UDO administration (P98220U)"
          checked={record.sharedP98220U}
          onChange={(sharedP98220U) => onChange({ sharedP98220U })}
        />
        <Checkbox
          id="rel-security"
          label="Granted UDO View Security (F00950W) to target EnterpriseOne operator roles"
          checked={record.viewSecurityGranted}
          onChange={(viewSecurityGranted) => onChange({ viewSecurityGranted })}
        />
        <Checkbox
          id="rel-smoke"
          label="Smoke-tested Classic Page inside E1 as a target operator role"
          checked={record.roleSmokePassed}
          onChange={(roleSmokePassed) => onChange({ roleSmokePassed })}
        />
      </div>
      {record.lastArtifact ? (
        <span mix={[muted, summaryMeta]}>
          {`Last tracked archive: ${record.lastArtifact}${record.updatedAt ? ` · Updated ${record.updatedAt}` : ''}`}
        </span>
      ) : null}
    </div>
  )
}

function renderClassicPageTab(options: {
  readonly spec: StackSpec
  readonly result: ExportHandoffResult | undefined
  readonly warnings: readonly LintFinding[]
  readonly busy: boolean
  readonly copiedRunbook: boolean
  readonly showRunbookPreview: boolean
  readonly showDevHandoff: boolean
  readonly copiedCmd: 'bake' | 'eject' | undefined
  readonly releaseRecord: ModeBReleaseRecord
  readonly trustFields: RemixNode
  readonly trustNotice: string | undefined
  readonly onUpdateReleaseRecord: (patch: Partial<ModeBReleaseRecord>) => void
  readonly onExportClassic: () => void
  readonly onCopyRunbook: () => void
  readonly onToggleRunbook: () => void
  readonly onToggleDevHandoff: () => void
  readonly onCopyCommand: (kind: 'bake' | 'eject', cmd: string) => void
}) {
  const {
    spec,
    result,
    warnings,
    busy,
    copiedRunbook,
    showRunbookPreview,
    showDevHandoff,
    copiedCmd,
    releaseRecord,
    trustFields,
    trustNotice,
    onUpdateReleaseRecord,
    onExportClassic,
    onCopyRunbook,
    onToggleRunbook,
    onToggleDevHandoff,
    onCopyCommand,
  } = options
  const runbookMarkdown = buildCncRunbookMarkdown(spec, buildVersion)
  const bakeCmd = `pnpm stack:bake ${spec.meta.id}.stack.json`
  const primaryLabel = resolveClassicExportLabel(busy, result)
  return (
    <>
      {renderExportBanner(result)}
      {renderSummaryStrip(spec, warnings)}
      {trustFields}
      {trustNotice ? (
        <Banner
          tone="danger"
          headline="Trusted signing key needs attention"
          guidance={trustNotice}
        />
      ) : null}

      <div mix={primaryExportRow}>
        <Button size="sm" variant="primary" disabled={busy} onPress={onExportClassic}>
          <Icon name="download" size={14} />
          {primaryLabel}
        </Button>
        <Button size="sm" variant="ghost" onPress={onToggleDevHandoff}>
          <Icon name="code" size={13} />
          {showDevHandoff ? 'Hide developer handoff' : 'Developer handoff (CLI)'}
        </Button>
      </div>

      {showDevHandoff ? (
        <div mix={runbookBox}>
          <span mix={sectionHeading}>Developer CLI bake command</span>
          <div mix={cmdRow}>
            <code mix={cmdCode}>{bakeCmd}</code>
            <Button size="sm" variant="secondary" onPress={() => onCopyCommand('bake', bakeCmd)}>
              <Icon name={copiedCmd === 'bake' ? 'check' : 'copy'} size={12} />
              {copiedCmd === 'bake' ? 'Copied' : 'Copy command'}
            </Button>
          </div>
        </div>
      ) : null}

      {renderModeBReleaseRecord({
        record: releaseRecord,
        onChange: onUpdateReleaseRecord,
      })}

      <div mix={runbookBox}>
        <div mix={runbookTop}>
          <span mix={sectionHeading}>CNC / UDO security review sheet</span>
          <div mix={runbookBtns}>
            <Button size="sm" variant="secondary" onPress={onCopyRunbook}>
              <Icon name={copiedRunbook ? 'check' : 'copy'} size={13} />
              {copiedRunbook ? 'Copied review sheet' : 'Copy review sheet'}
            </Button>
            <Button size="sm" variant="ghost" onPress={onToggleRunbook}>
              {showRunbookPreview ? 'Hide preview' : 'Preview runbook'}
            </Button>
          </div>
        </div>
        {showRunbookPreview ? <pre mix={runbookPre}>{runbookMarkdown}</pre> : null}
      </div>

      {renderClassicPostExportDetails(result, warnings)}
    </>
  )
}

function renderCliCommandsBox(options: {
  readonly commands: { readonly bakeCommand: string; readonly ejectCommand: string }
  readonly copiedCmd: 'bake' | 'eject' | undefined
  readonly onCopyCommand: (kind: 'bake' | 'eject', cmd: string) => void
}) {
  const { commands, copiedCmd, onCopyCommand } = options
  return (
    <div mix={runbookBox}>
      <span mix={sectionHeading}>CLI bake and standalone eject commands</span>
      <div mix={cmdRow}>
        <code mix={cmdCode}>{commands.bakeCommand}</code>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => onCopyCommand('bake', commands.bakeCommand)}
        >
          <Icon name={copiedCmd === 'bake' ? 'check' : 'copy'} size={12} />
          {copiedCmd === 'bake' ? 'Copied' : 'Copy bake'}
        </Button>
      </div>
      <div mix={cmdRow}>
        <code mix={cmdCode}>{commands.ejectCommand}</code>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => onCopyCommand('eject', commands.ejectCommand)}
        >
          <Icon name={copiedCmd === 'eject' ? 'check' : 'copy'} size={12} />
          {copiedCmd === 'eject' ? 'Copied' : 'Copy eject'}
        </Button>
      </div>
    </div>
  )
}

function renderAndroidExportTab(options: {
  readonly spec: StackSpec
  readonly config: AndroidExportConfig
  readonly busy: boolean
  readonly notice: string | undefined
  readonly trustFields: RemixNode
  readonly showDevHandoff: boolean
  readonly copiedCmd: 'bake' | 'eject' | undefined
  readonly onChangeConfig: (patch: Partial<AndroidExportConfig>) => void
  readonly onToggleDevHandoff: () => void
  readonly onDownloadAndroidZip: () => void
  readonly onCopyCommand: (kind: 'bake' | 'eject', cmd: string) => void
}) {
  const {
    spec,
    config,
    busy,
    notice,
    trustFields,
    showDevHandoff,
    copiedCmd,
    onChangeConfig,
    onToggleDevHandoff,
    onDownloadAndroidZip,
    onCopyCommand,
  } = options
  const readiness = inspectAndroidExportReadiness(spec, config)
  const commands = buildAndroidExportCommands(spec, config)
  const issueNoun = readiness.errors.length === 1 ? 'issue' : 'issues'

  return (
    <div mix={androidGrid}>
      <div mix={summaryStrip}>
        <div mix={summaryMain}>
          <strong mix={summaryTitle}>Android rugged handheld export</strong>
          <span mix={[muted, summaryMeta]}>
            Generates a standalone Zebra/Honeywell project with stack.json, HTTPS-only AIS guard,
            and SQLite offline durability.
          </span>
        </div>
        <StatusBadge
          tone={readiness.ok ? 'success' : 'danger'}
          icon={readiness.ok ? 'check' : 'alert'}
          label={readiness.ok ? 'Android ready' : `${readiness.errors.length} ${issueNoun}`}
        />
      </div>

      {notice ? (
        <Banner tone="success" headline="Android project exported" guidance={notice} />
      ) : null}

      {!readiness.ok ? (
        <div mix={warnBox}>
          <span mix={sectionHeading}>Fix before exporting for Android</span>
          <ul mix={warnList}>
            {readiness.errors.map((err, idx) => (
              <li key={idx} mix={warnItem}>
                {err}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div mix={androidFields}>
        <TextField
          id="export-android-pkg"
          label="Android package ID (reverse-DNS)"
          value={config.androidPackage}
          placeholder="org.example.warehouse"
          onChange={(androidPackage) => onChangeConfig({ androidPackage })}
        />
        <TextField
          id="export-android-ais"
          label="Default AIS server URL (optional, HTTPS only)"
          value={config.defaultAisUrl}
          placeholder="https://ais.example.com"
          onChange={(defaultAisUrl) => onChangeConfig({ defaultAisUrl })}
        />
        <SelectField
          id="export-android-scanner"
          label="Hardware scanner preset"
          value={config.scannerPreset}
          options={SCANNER_OPTIONS}
          onChange={(val) => {
            if (isScannerPreset(val)) {
              onChangeConfig({ scannerPreset: val })
            }
          }}
        />
      </div>
      {trustFields}

      <div mix={primaryExportRow}>
        <Button
          size="sm"
          variant="primary"
          disabled={!readiness.ok || busy}
          onPress={onDownloadAndroidZip}
        >
          <Icon name="download" size={14} />
          {busy ? 'Building Android .zip…' : 'Download Android Project (.zip)'}
        </Button>
        <Button size="sm" variant="ghost" onPress={onToggleDevHandoff}>
          <Icon name="code" size={13} />
          {showDevHandoff ? 'Hide CLI commands' : 'Developer handoff (CLI)'}
        </Button>
      </div>

      {showDevHandoff ? renderCliCommandsBox({ commands, copiedCmd, onCopyCommand }) : null}
    </div>
  )
}

interface IgnitionExportConfig {
  readonly projectName: string
  readonly connectionProfile: string
  readonly pageRoute: string
}

function buildIgnitionExportCommands(spec: StackSpec, config: IgnitionExportConfig) {
  const fileArg = `${spec.meta.id}.stack.json`
  const flags = [
    `--project=${config.projectName}`,
    `--profile=${config.connectionProfile}`,
    `--route=${config.pageRoute}`,
  ].join(' ')
  return {
    bakeCommand: `pnpm stack:bake ${fileArg} --target=ignition ${flags}`,
    ejectCommand: `pnpm stack:eject ${fileArg} ${spec.meta.id}-hmi --target=ignition ${flags}`,
  }
}

function renderIgnitionExportTab(options: {
  readonly spec: StackSpec
  readonly config: IgnitionExportConfig
  readonly busy: boolean
  readonly notice: string | undefined
  readonly showDevHandoff: boolean
  readonly copiedCmd: 'bake' | 'eject' | undefined
  readonly onChangeConfig: (patch: Partial<IgnitionExportConfig>) => void
  readonly onToggleDevHandoff: () => void
  readonly onDownloadBakedZip: () => void
  readonly onDownloadLauncherZip: () => void
  readonly onCopyCommand: (kind: 'bake' | 'eject', cmd: string) => void
}) {
  const {
    spec,
    config,
    busy,
    notice,
    showDevHandoff,
    copiedCmd,
    onChangeConfig,
    onToggleDevHandoff,
    onDownloadBakedZip,
    onDownloadLauncherZip,
    onCopyCommand,
  } = options
  const commands = buildIgnitionExportCommands(spec, config)
  const tagCount = Object.keys(spec.tags ?? {}).length
  return (
    <div mix={bodyGrid}>
      {notice ? <Banner tone="success" headline={notice} /> : null}
      <Banner
        tone="info"
        headline="Ignition 8.3 Perspective project (.zip)"
        guidance={`Generates project.json, Perspective view.json (${tagCount} PLC tag binding${tagCount === 1 ? '' : 's'}), page-config, and gateway hooks.`}
      />
      <TextField
        id="export-ign-project"
        label="Ignition project name"
        value={config.projectName}
        onChange={(projectName) => onChangeConfig({ projectName })}
      />
      <TextField
        id="export-ign-profile"
        label="Gateway AIS connection profile"
        value={config.connectionProfile}
        placeholder="default"
        onChange={(connectionProfile) => onChangeConfig({ connectionProfile })}
      />
      <TextField
        id="export-ign-route"
        label="Perspective page route"
        value={config.pageRoute}
        placeholder={`/e1/${spec.meta.id}`}
        onChange={(pageRoute) => onChangeConfig({ pageRoute })}
      />
      <div mix={primaryExportRow}>
        <div mix={runbookBtns}>
          <Button size="sm" variant="primary" disabled={busy} onPress={onDownloadBakedZip}>
            <Icon name="download" size={14} />
            {busy ? 'Packaging Ignition .zip…' : 'Download Standalone .zip'}
          </Button>
          <Button size="sm" variant="secondary" disabled={busy} onPress={onDownloadLauncherZip}>
            <Icon name="download" size={14} />
            Download Catalog Launcher .zip
          </Button>
        </div>
        <Button size="sm" variant="ghost" onPress={onToggleDevHandoff}>
          <Icon name="code" size={13} />
          {showDevHandoff ? 'Hide CLI commands' : 'Developer handoff (CLI)'}
        </Button>
      </div>
      {showDevHandoff ? (
        <div mix={runbookBox}>
          <span mix={sectionHeading}>CLI bake and standalone eject commands</span>
          <div mix={cmdRow}>
            <code mix={cmdCode}>{commands.bakeCommand}</code>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => onCopyCommand('bake', commands.bakeCommand)}
            >
              <Icon name={copiedCmd === 'bake' ? 'check' : 'copy'} size={12} />
              {copiedCmd === 'bake' ? 'Copied' : 'Copy bake'}
            </Button>
          </div>
          <div mix={cmdRow}>
            <code mix={cmdCode}>{commands.ejectCommand}</code>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => onCopyCommand('eject', commands.ejectCommand)}
            >
              <Icon name={copiedCmd === 'eject' ? 'check' : 'copy'} size={12} />
              {copiedCmd === 'eject' ? 'Copied' : 'Copy eject'}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

interface ExportModalState {
  activeTab: 'e1' | 'android' | 'ignition'
  copiedRunbook: boolean
  showRunbookPreview: boolean
  showDevHandoff: boolean
  androidBusy: boolean
  androidNotice: string | undefined
  ignitionBusy: boolean
  ignitionNotice: string | undefined
  copiedCmd: 'bake' | 'eject' | undefined
  lastSpecId: string
  lastTrackedArtifact: string | undefined
  releaseRecord: ModeBReleaseRecord
  androidConfig: AndroidExportConfig
  ignitionConfig: IgnitionExportConfig
  trustKeyId: string
  trustPublicKeyHex: string
  trustEnvironments: string
  trustNotice: string | undefined
}

function renderTrustPinFields(
  fields: TrustPinFields,
  onChange: (patch: Partial<TrustPinFields>) => void,
): RemixNode {
  return (
    <div mix={runbookBox}>
      <span mix={sectionHeading}>Classic Page trusted signing key (Ed25519)</span>
      <span mix={[muted, summaryMeta]}>
        Embed only the public key and key ID generated by the Promotion wizard so the deployed
        Player verifies signed apps. Private keys are never stored or packaged.
      </span>
      <div mix={releaseMetaRow}>
        <TextField
          id="export-trust-key-id"
          label="Trusted signing key ID"
          value={fields.keyId}
          placeholder="pd-key-2026"
          onChange={(keyId) => onChange({ keyId })}
        />
        <TextField
          id="export-trust-public-key"
          label="Trusted Ed25519 public key"
          value={fields.publicKeyHex}
          placeholder="64-character hex public key"
          onChange={(publicKeyHex) => onChange({ publicKeyHex })}
        />
        <TextField
          id="export-trust-environments"
          label="Allowed JDE environments"
          value={fields.environmentsText}
          placeholder="JPD920"
          onChange={(environmentsText) => onChange({ environmentsText })}
        />
      </div>
    </div>
  )
}

const TARGET_UNLOCK_COPY: Readonly<Record<StackTarget, string>> = {
  e1: 'Generates a single-file Classic Page zip ready to upload into EnterpriseOne Manage Content.',
  android:
    'Unlocks Zebra / Honeywell barcode scanner configuration, Android preflight checks, and standalone .zip export.',
  ios: 'Unlocks iOS handheld layout checks and mobile bundle export.',
  ignition:
    'Unlocks Ignition 8.3 Perspective project export, PLC tag binding validation, and gateway route configuration.',
}

function renderDisabledTargetCallout(
  target: StackTarget,
  onEnableTarget?: (target: StackTarget) => void,
) {
  const label = TARGET_FRIENDLY_NAMES[target]
  return (
    <div mix={disabledTargetBox}>
      <div mix={disabledTargetRow}>
        <StatusBadge tone="info" icon="info" label="Not enabled for this Stack" />
        {onEnableTarget ? (
          <Button size="sm" variant="primary" onPress={() => onEnableTarget(target)}>
            {`Enable ${label}`}
          </Button>
        ) : null}
      </div>
      <span mix={[muted, summaryMeta]}>{TARGET_UNLOCK_COPY[target]}</span>
    </div>
  )
}

function renderActiveExportTab(options: {
  readonly st: ExportModalState
  readonly spec: StackSpec
  readonly result: ExportHandoffResult | undefined
  readonly warnings: readonly LintFinding[]
  readonly busy: boolean
  readonly trustFields: RemixNode
  readonly onEnableTarget?: ((target: StackTarget) => void) | undefined
  readonly onExportClassic: () => void
  readonly onRender: () => void
  readonly onDownloadAndroidZip: () => void
  readonly onDownloadIgnitionZip: (mode: 'baked' | 'catalog') => void
}) {
  const {
    st,
    spec,
    result,
    warnings,
    busy,
    trustFields,
    onEnableTarget,
    onExportClassic,
    onRender,
    onDownloadAndroidZip,
    onDownloadIgnitionZip,
  } = options
  const declared = new Set(resolveStackTargets(spec))
  const copyCmd = (kind: 'bake' | 'eject', cmd: string) => {
    void navigator.clipboard?.writeText(cmd).catch(() => undefined)
    st.copiedCmd = kind
    onRender()
  }
  if (st.activeTab === 'e1') {
    return (
      <>
        {!declared.has('e1') ? renderDisabledTargetCallout('e1', onEnableTarget) : null}
        {renderClassicPageTab({
          spec,
          result,
          warnings,
          busy,
          copiedRunbook: st.copiedRunbook,
          showRunbookPreview: st.showRunbookPreview,
          showDevHandoff: st.showDevHandoff,
          copiedCmd: st.copiedCmd,
          releaseRecord: st.releaseRecord,
          trustFields,
          trustNotice: st.trustNotice,
          onUpdateReleaseRecord: (patch) => {
            st.releaseRecord = {
              ...st.releaseRecord,
              ...patch,
              updatedAt: new Date().toLocaleTimeString(),
            }
            saveReleaseRecord(spec.meta.id, st.releaseRecord)
            onRender()
          },
          onExportClassic,
          onCopyRunbook: () => {
            void navigator.clipboard
              ?.writeText(buildCncRunbookMarkdown(spec, buildVersion))
              .catch(() => undefined)
            st.copiedRunbook = true
            onRender()
          },
          onToggleRunbook: () => {
            st.showRunbookPreview = !st.showRunbookPreview
            onRender()
          },
          onToggleDevHandoff: () => {
            st.showDevHandoff = !st.showDevHandoff
            onRender()
          },
          onCopyCommand: copyCmd,
        })}
      </>
    )
  }
  if (st.activeTab === 'android') {
    if (!declared.has('android')) {
      return renderDisabledTargetCallout('android', onEnableTarget)
    }
    return renderAndroidExportTab({
      spec,
      config: st.androidConfig,
      busy: st.androidBusy,
      notice: st.androidNotice,
      trustFields,
      showDevHandoff: st.showDevHandoff,
      copiedCmd: st.copiedCmd,
      onChangeConfig: (patch) => {
        st.androidConfig = { ...st.androidConfig, ...patch }
        onRender()
      },
      onToggleDevHandoff: () => {
        st.showDevHandoff = !st.showDevHandoff
        onRender()
      },
      onDownloadAndroidZip,
      onCopyCommand: copyCmd,
    })
  }
  if (!declared.has('ignition')) {
    return renderDisabledTargetCallout('ignition', onEnableTarget)
  }
  return renderIgnitionExportTab({
    spec,
    config: st.ignitionConfig,
    busy: st.ignitionBusy,
    notice: st.ignitionNotice,
    showDevHandoff: st.showDevHandoff,
    copiedCmd: st.copiedCmd,
    onChangeConfig: (patch) => {
      st.ignitionConfig = { ...st.ignitionConfig, ...patch }
      onRender()
    },
    onToggleDevHandoff: () => {
      st.showDevHandoff = !st.showDevHandoff
      onRender()
    },
    onDownloadBakedZip: () => onDownloadIgnitionZip('baked'),
    onDownloadLauncherZip: () => onDownloadIgnitionZip('catalog'),
    onCopyCommand: copyCmd,
  })
}

function buildExportTargetOptions(spec: StackSpec) {
  const declaredTargets = new Set(resolveStackTargets(spec))
  return [
    {
      value: 'e1' as const,
      label: declaredTargets.has('e1')
        ? TARGET_FRIENDLY_NAMES.e1
        : `${TARGET_FRIENDLY_NAMES.e1} (Off)`,
    },
    {
      value: 'android' as const,
      label: declaredTargets.has('android')
        ? TARGET_FRIENDLY_NAMES.android
        : `${TARGET_FRIENDLY_NAMES.android} (Off)`,
    },
    {
      value: 'ignition' as const,
      label: declaredTargets.has('ignition')
        ? TARGET_FRIENDLY_NAMES.ignition
        : `${TARGET_FRIENDLY_NAMES.ignition} (Off)`,
    },
  ]
}

function syncModalSpecState(
  st: ExportModalState,
  spec: StackSpec,
  result: ExportHandoffResult | undefined,
): void {
  if (st.lastSpecId !== spec.meta.id) {
    st.lastSpecId = spec.meta.id
    st.releaseRecord = loadReleaseRecord(spec)
    st.lastTrackedArtifact = st.releaseRecord.lastArtifact
    st.trustEnvironments = st.releaseRecord.targetEnv
    st.androidConfig = {
      androidPackage: defaultAndroidPackageForStack(spec),
      defaultAisUrl: '',
      scannerPreset: 'keyboard-wedge',
    }
    st.ignitionConfig = {
      projectName: defaultIgnitionProjectName(spec),
      connectionProfile: 'default',
      pageRoute: `/e1/${spec.meta.id}`,
    }
    st.androidNotice = undefined
    st.ignitionNotice = undefined
    st.copiedCmd = undefined
    st.showDevHandoff = false
  }
  if (result?.kind === 'zip' && result.filename !== st.lastTrackedArtifact) {
    st.lastTrackedArtifact = result.filename
    st.releaseRecord = {
      ...st.releaseRecord,
      lastArtifact: result.filename,
      updatedAt: new Date().toLocaleTimeString(),
    }
    saveReleaseRecord(spec.meta.id, st.releaseRecord)
  }
}

function createInitialExportModalState(): ExportModalState {
  const storedPublicKey = loadSigningPublicKey()
  return {
    activeTab: 'e1',
    copiedRunbook: false,
    showRunbookPreview: false,
    showDevHandoff: false,
    androidBusy: false,
    androidNotice: undefined,
    ignitionBusy: false,
    ignitionNotice: undefined,
    copiedCmd: undefined,
    lastSpecId: '',
    lastTrackedArtifact: undefined,
    releaseRecord: {
      udoName: '',
      targetEnv: 'JDV920',
      uploadedP982400: false,
      sharedP98220U: false,
      viewSecurityGranted: false,
      roleSmokePassed: false,
    },
    androidConfig: { androidPackage: '', defaultAisUrl: '', scannerPreset: 'keyboard-wedge' },
    ignitionConfig: { projectName: '', connectionProfile: 'default', pageRoute: '/e1/stack' },
    trustKeyId: storedPublicKey?.keyId ?? '',
    trustPublicKeyHex: storedPublicKey?.publicKeyHex ?? '',
    trustEnvironments: '',
    trustNotice: undefined,
  }
}

function applyTrustFieldsPatch(
  st: ExportModalState,
  patch: Partial<TrustPinFields>,
  onRender: () => void,
): void {
  if (patch.keyId !== undefined) {
    st.trustKeyId = patch.keyId
  }
  if (patch.publicKeyHex !== undefined) {
    st.trustPublicKeyHex = patch.publicKeyHex
  }
  if (patch.environmentsText !== undefined) {
    st.trustEnvironments = patch.environmentsText
  }
  st.trustNotice = undefined
  onRender()
}

async function downloadAndroidZip(
  st: ExportModalState,
  spec: StackSpec,
  onRender: () => void,
): Promise<void> {
  const trust = resolveTrustManifestFields({
    keyId: st.trustKeyId,
    publicKeyHex: st.trustPublicKeyHex,
    environmentsText: st.trustEnvironments,
  })
  if (trust.error !== undefined) {
    st.androidNotice = `Trusted signing key: ${trust.error}`
    onRender()
    return
  }
  st.androidBusy = true
  st.androidNotice = undefined
  onRender()
  try {
    const baked = await bakeAndroidProjectBrowserZip(spec, buildVersion, {
      ...st.androidConfig,
      ...(trust.manifest !== undefined ? { trustManifest: trust.manifest } : {}),
    })
    const copy = new Uint8Array(baked.bytes.byteLength)
    copy.set(baked.bytes)
    downloadBlob(new Blob([copy], { type: 'application/zip' }), baked.filename)
    st.androidNotice = `Downloaded ${baked.filename} (${baked.files.length} files, ${formatKb(baked.bytes.byteLength)}).`
  } catch (caught: unknown) {
    st.androidNotice = `Android export failed: ${caught instanceof Error ? caught.message : String(caught)}`
  } finally {
    st.androidBusy = false
    onRender()
  }
}

async function downloadIgnitionZip(
  st: ExportModalState,
  spec: StackSpec,
  mode: 'baked' | 'catalog',
  onRender: () => void,
): Promise<void> {
  st.ignitionBusy = true
  st.ignitionNotice = undefined
  onRender()
  try {
    const baked = await bakeIgnitionProjectBrowserZip({
      spec,
      version: buildVersion,
      mode,
      projectName: st.ignitionConfig.projectName,
      connectionProfile: st.ignitionConfig.connectionProfile,
      pageRoute: st.ignitionConfig.pageRoute,
    })
    const copy = new Uint8Array(baked.bytes.byteLength)
    copy.set(baked.bytes)
    downloadBlob(new Blob([copy], { type: 'application/zip' }), baked.filename)
    st.ignitionNotice = `Downloaded ${baked.filename} (${baked.files.length} files, ${formatKb(baked.bytes.byteLength)}).`
  } catch (caught: unknown) {
    st.ignitionNotice = `Ignition export failed: ${caught instanceof Error ? caught.message : String(caught)}`
  } finally {
    st.ignitionBusy = false
    onRender()
  }
}

/** Post-export handoff modal summarizing Classic Page, Android, and Ignition 8.3 export flows. */
export function ExportHandoffModal(handle: Handle<ExportHandoffModalProps>) {
  const st = createInitialExportModalState()
  const onRender = () => requestRender(handle)
  const updateTrustFields = (patch: Partial<TrustPinFields>) => {
    applyTrustFieldsPatch(st, patch, onRender)
  }

  return () => {
    const {
      spec,
      result,
      warnings = result?.warnings ?? [],
      busy = false,
      onEnableTarget,
      onRedownloadZip,
      onDownloadJson,
      onClose,
    } = handle.props
    syncModalSpecState(st, spec, result)

    const declaredTargets = new Set(resolveStackTargets(spec))
    const activeTargetEnabled = declaredTargets.has(st.activeTab)
    const modalSubtitle = activeTargetEnabled
      ? 'Configure deployment settings below, then download the ready-to-upload package.'
      : 'Choose a deployment target below.'

    return (
      <ModalDialog
        size="lg"
        title={`Export ${spec.meta.title}`}
        subtitle={modalSubtitle}
        onCancel={onClose}
        footer={
          <>
            <span mix={footerSpacer}>
              <Button size="sm" variant="ghost" onPress={onDownloadJson}>
                <Icon name="code" size={14} />
                Source JSON
              </Button>
              <Button size="sm" variant="secondary" onPress={() => downloadOmwManifest(spec)}>
                <Icon name="file" size={14} />
                OMW Manifest
              </Button>
            </span>
            <Button size="sm" variant="secondary" onPress={onClose}>
              Close
            </Button>
          </>
        }
      >
        <div mix={bodyGrid}>
          <SegmentedControl<'e1' | 'android' | 'ignition'>
            ariaLabel="Export target"
            role="tablist"
            fullWidth
            value={st.activeTab}
            options={buildExportTargetOptions(spec)}
            onChange={(tabId) => {
              st.activeTab = tabId
              onRender()
            }}
          />
          <Banner
            tone="warning"
            headline="Ejecting a stack leaves Rondo’s guarantee boundary"
            guidance="Your team takes responsibility for verifying and maintaining the ejected app."
          />
          {renderActiveExportTab({
            st,
            spec,
            result,
            warnings,
            busy,
            trustFields: renderTrustPinFields(
              {
                keyId: st.trustKeyId,
                publicKeyHex: st.trustPublicKeyHex,
                environmentsText: st.trustEnvironments,
              },
              updateTrustFields,
            ),
            onEnableTarget,
            onExportClassic: () => {
              const trust = resolveTrustManifestFields({
                keyId: st.trustKeyId,
                publicKeyHex: st.trustPublicKeyHex,
                environmentsText: st.trustEnvironments,
              })
              if (trust.error !== undefined) {
                st.trustNotice = trust.error
                onRender()
                return
              }
              st.trustNotice = undefined
              onRedownloadZip(trust.manifest)
            },
            onRender,
            onDownloadAndroidZip: () => {
              void downloadAndroidZip(st, spec, onRender)
            },
            onDownloadIgnitionZip: (mode) => {
              void downloadIgnitionZip(st, spec, mode, onRender)
            },
          })}
        </div>
      </ModalDialog>
    )
  }
}

const bodyGrid = css({ display: 'grid', gap: '12px', minWidth: 0 })
const primaryExportRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const summaryStrip = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '10px 12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const summaryMain = css({ display: 'grid', gap: '2px', minWidth: 0 })
const summaryTitle = css({ fontSize: typeScale.sm, fontWeight: 700, color: color.text })
const summaryMeta = css({ fontSize: typeScale.xs })
const disabledTargetBox = css({
  display: 'grid',
  gap: '6px',
  padding: '12px 14px',
  borderRadius: '8px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const disabledTargetRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const sectionHeading = css({
  fontSize: typeScale.xs,
  fontWeight: 700,
  color: color.textSecondary,
})
const warnBox = css({
  display: 'grid',
  gap: '6px',
  padding: '10px 12px',
  borderRadius: '6px',
  background: color.warningTint,
  border: `1px solid ${color.warning}`,
})
const warnList = css({
  margin: 0,
  paddingLeft: '18px',
  display: 'grid',
  gap: '4px',
})
const warnItem = css({ fontSize: typeScale.sm, color: color.text })
const filesBox = css({ display: 'grid', gap: '6px' })
const fileChips = css({ display: 'flex', flexWrap: 'wrap', gap: '6px' })
const fileChip = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  padding: '3px 7px',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  color: color.text,
})
const stepsSection = css({ display: 'grid', gap: '8px' })
const stepsList = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gap: '8px',
})
const stepRow = css({
  display: 'grid',
  gridTemplateColumns: '22px minmax(0, 1fr)',
  gap: '10px',
  alignItems: 'start',
})
const stepNum = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '22px',
  height: '22px',
  borderRadius: '999px',
  background: color.brandTint,
  color: color.brand,
  fontSize: typeScale.xs,
  fontWeight: 700,
})
const stepCopy = css({ display: 'grid', gap: '2px', minWidth: 0 })
const stepTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const stepDetail = css({ fontSize: typeScale.sm, lineHeight: 1.45 })
const footerSpacer = css({
  display: 'inline-flex',
  flexWrap: 'wrap',
  gap: '6px',
  marginRight: 'auto',
})
const runbookBox = css({
  display: 'grid',
  gap: '8px',
  padding: '10px 12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const runbookTop = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const runbookBtns = css({ display: 'inline-flex', flexWrap: 'wrap', gap: '6px' })
const runbookPre = css({
  margin: 0,
  padding: '10px',
  borderRadius: '6px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  lineHeight: 1.5,
  whiteSpace: 'pre-wrap',
  maxHeight: '220px',
  overflowY: 'auto',
})
const androidGrid = css({ display: 'grid', gap: '12px', minWidth: 0 })
const androidFields = css({ display: 'grid', gap: '8px' })
const cmdRow = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  gap: '8px',
  alignItems: 'center',
})
const cmdCode = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  padding: '6px 8px',
  borderRadius: '4px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  overflowX: 'auto',
  whiteSpace: 'nowrap',
})
const releaseMetaRow = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
  gap: '8px',
})
const releaseChecks = css({
  display: 'grid',
  gap: '6px',
})
