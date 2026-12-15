import {
  CLASSIC_PAGE_TRUST_FILE as JDE_CLASSIC_PAGE_TRUST_FILE,
  injectTrustManifestScriptTag as jdeInjectTrustManifestScriptTag,
  packageClassicPage as packageClassicPageBase,
  type PackageClassicPageOptions as BasePackageClassicPageOptions,
  type PackageClassicPageResult,
} from '@tamesystems/jde-classic-page'
import {
  parseStackTrustManifest,
  renderStackTrustManifestScript,
  type StackTrustManifest,
} from '@tamesystems/rondo-host'

export {
  formatPackageSummary,
  type PackageClassicPageResult as PackageResult,
} from '@tamesystems/jde-classic-page'

export const CLASSIC_PAGE_TRUST_FILE = JDE_CLASSIC_PAGE_TRUST_FILE
export const injectTrustManifestScriptTag = jdeInjectTrustManifestScriptTag

export interface PackageClassicPageOptions extends BasePackageClassicPageOptions {
  /** Validated pins embedded into the packaged Classic Page zip and its digest receipt. */
  readonly trustManifest?: StackTrustManifest | undefined
}

/** Packages a Classic Page, optionally embedding a validated Ed25519 trust manifest. */
export function packageClassicPage(options: PackageClassicPageOptions): PackageClassicPageResult {
  let trustManifestScript = options.trustManifestScript
  if (options.trustManifest !== undefined) {
    const parsed = parseStackTrustManifest(options.trustManifest)
    if (!parsed.ok) {
      throw new Error(parsed.error)
    }
    trustManifestScript = renderStackTrustManifestScript(parsed.manifest)
  }
  return packageClassicPageBase({
    ...options,
    ...(trustManifestScript !== undefined ? { trustManifestScript } : {}),
  })
}
export {
  STATUS_ARGS,
  TAG_PATTERN,
  UNKNOWN_VERSION,
  describeBuild,
  gitAt,
  gitProblem,
  isBuildVersion,
  isNodeError,
  packageName,
  readBuildVersion,
  releaseAt,
  releaseOf,
  retryWhileHeld,
  savePackage,
  versionIn,
  type Git,
  type Saved,
  type WriteFile,
} from './build-version.ts'
export { findPackageProblems } from './classic-page.ts'
export { readZipEntries } from '@tamesystems/jde-classic-page'
export {
  bakeIgnitionProjectBrowserZip,
  buildIgnitionProjectFiles,
  defaultIgnitionProjectName,
  findNativePerspectiveUnsupportedReasons,
  pushIgnitionProjectToGateway,
  type IgnitionBrowserZipResult,
  type IgnitionExportSpecLike,
  type IgnitionExportTagSpec,
  type IgnitionGatewayPushOptions,
  type IgnitionGatewayPushResult,
  type IgnitionProjectOptions,
} from './ignition-project.ts'
export {
  compileTarget,
  compileTargetZip,
  type CompiledTargetBundle,
  type CompiledTargetFile,
  type CompiledTargetZip,
  type CompileTargetKind,
  type CompileTargetOptions,
  type CompileTargetSpecLike,
} from './target-compiler.ts'
export {
  captureInHeadlessE1Shell,
  renderReviewGallery,
  type CapturedStep,
  type HeadlessCaptureOptions,
  type ReviewGalleryOptions,
} from './e1-capture.ts'
export {
  checkProductionConfig,
  findChrome,
  renderInteractiveE1Shell,
  runInHeadlessE1Shell,
  serveStaticDist,
  startInteractiveE1Shell,
  type HeadlessSmokeOptions,
  type InteractiveShellOptions,
  type InteractiveShellServerOptions,
  type ProductionConfigCheckOptions,
} from './e1-shell.ts'
export {
  buildTeamsApprovalCard,
  createPortalGatewayHandler,
  createSqlitePortalNonceStore,
  signApprovalCallbackToken,
  signPortalInviteToken,
  verifyPortalInviteToken,
  type ApprovalCallbackClaims,
  type GatewayWorkflowAdapter,
  type PortalAuditRecord,
  type PortalDispatchContext,
  type PortalGatewayHandler,
  type PortalGatewayOptions,
  type PortalGatewayRequest,
  type PortalGatewayResponse,
  type PortalInviteClaims,
  type PortalNonceStore,
  type SqlitePortalNonceStore,
  type SqlitePortalNonceStoreOptions,
} from './portal-gateway.ts'
export { createZip, type ZipEntry } from './zip.ts'
