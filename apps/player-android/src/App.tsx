/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import {
  listJdeNotifications,
  observeEnterpriseOneExpiry,
  type AisSessionExpiredError,
  type EnterpriseOne,
  type JdeNotificationItem,
  type WatchlistAlertEvent,
} from '@tamesystems/rondo-host'
import {
  compileMediaObjectUploadIntent,
  createFleetTelemetryCollector,
  createPreparedDispatchUnit,
  createSingleFlightAuthCoordinator,
  createStackHostController,
  createWatchlistAlertMonitor,
  dispatchPreparedMutation,
  effectScopeKey,
  executeIntent,
  isStackEntitled,
  type GeoPoint,
  type HostOperatingContext,
  type LabelPrinterDriver,
  type StackCatalogConfig,
  type StackHostController,
  type StackRuntimeEnv,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'
import {
  DraftStatusScreen,
  FilterBar,
  FullWidthActions,
  handheldMetrics as m,
  NativeButton,
  NativeStackRenderer,
  NativeText,
  NativeTextField,
  NativeThemeProvider,
  Notice,
  RecordRow,
  Surface,
  WorkContextBar,
  WorkflowFrame,
  type NativeThemeMode,
  type OperatorFeedback,
} from '@tamesystems/rondo-ui-native'

import { AlertsDrawerSheet } from './AlertsDrawerSheet.tsx'
import { InlineReauthSheet } from './auth/InlineReauthSheet.tsx'
import { ShiftHandoffSheet } from './auth/ShiftHandoffSheet.tsx'
import {
  clearStoredAndroidSession,
  connectSessionToEnterpriseOne,
  loadStoredAndroidSession,
  signInWithAisToken,
  signInWithOidcBearer,
  signInWithOidcPkce,
  type AuthMode,
  type OidcPkceSignInRequest,
  type SecureKeyValueStore,
  type StoredAndroidSession,
} from './auth/secure-session.ts'
import {
  createDemoAndroidEnterpriseOne,
  createDemoAndroidStacks,
  loadAndroidJdeCatalogWithTrust,
} from './catalog.ts'
import {
  parseAndroidManagedConfig,
  type AndroidManagedConfig,
  type AndroidOidcConfig,
} from './config/mdm-config.ts'
import { readAndroidManagedConfig } from './config/managed-config-runtime.ts'
import { createAndroidOperatorFeedback } from './feedback/operator-feedback.ts'
import {
  FleetDiagnosticsModal,
  instrumentEnterpriseOneTelemetry,
} from './FleetDiagnosticsModal.tsx'
import { createExpoPhotoCaptureDriver } from './hardware/camera-driver.ts'
import { CameraScanModal, type CameraScanModalProps } from './hardware/CameraScanModal.tsx'
import {
  subscribeNativeConnectivity,
  type NativeConnectivityModule,
} from './hardware/connectivity.ts'
import {
  authenticateExpoBiometric,
  captureExpoLocation,
  pickExpoSpreadsheet,
  shareExpoPdfDataUri,
  subscribeHardwareKeys,
  type BiometricAuthResult,
  type SpreadsheetImportResult,
} from './hardware/device-bridges.ts'
import {
  createAndroidLabelPrinterDriver,
  formatPrinterSummary,
  loadLabelPrinterSettings,
  saveLabelPrinterSettings,
  type LabelPrinterSettings,
  type NativeLabelPrinterModule,
} from './hardware/printer-driver.ts'
import { PrinterSetupModal } from './hardware/PrinterSetupModal.tsx'
import {
  claimHoneywellScanner,
  createScannerDriver,
  provisionZebraDataWedgeProfile,
  releaseHoneywellScanner,
  type PhotoCaptureDriver,
  type ScannerDriver,
} from './hardware/scanner-driver.ts'
import {
  createOfflinePhotoOutbox,
  type OfflinePhotoOutbox,
} from './storage/offline-photo-outbox.ts'
import { openDefaultAndroidStackRuntimeEnv } from './storage/sqlite-runtime-env.ts'

export interface AndroidPlayerAppProps {
  readonly defaultAisBaseUrl?: string | undefined
  readonly managedConfig?: Partial<AndroidManagedConfig> | undefined
  /** Expo app config `extra` record (including a packaged trust manifest when present). */
  readonly appExtra?: unknown
  readonly catalogConfig?: StackCatalogConfig | undefined
  readonly runtimeEnv?: StackRuntimeEnv | undefined
  readonly secureStore?: SecureKeyValueStore | undefined
  readonly scanner?: ScannerDriver | undefined
  readonly photoDriver?: PhotoCaptureDriver | undefined
  readonly labelPrinter?: LabelPrinterDriver | undefined
  readonly nativePrinterModule?: NativeLabelPrinterModule | undefined
  readonly nativeConnectivityModule?: NativeConnectivityModule | undefined
  readonly connectivityFetch?: typeof fetch | undefined
  readonly photoOutbox?: OfflinePhotoOutbox | undefined
  readonly feedback?: OperatorFeedback | undefined
  readonly isOnline?: boolean | undefined
  readonly initialEnterpriseOne?: EnterpriseOne | undefined
  readonly initialStacks?: readonly StackSpec[] | undefined
  /** Optional custom OIDC browser PKCE launcher (defaults to `expo-web-browser`). */
  readonly onOidcLaunchAuth?: OidcPkceSignInRequest['launchAuth'] | undefined
  /** Optional camera view override for `<CameraScanModal />` testing. */
  readonly renderCamera?: CameraScanModalProps['renderCamera'] | undefined
  /** Optional custom inline re-authentication handler (defaults to AIS token / OIDC PKCE). */
  readonly onReauthenticate?:
    | ((req: {
        readonly mode: AuthMode
        readonly password?: string | undefined
      }) => Promise<EnterpriseOne>)
    | undefined
  /** Optional shared-device idle auto-lock timeout in milliseconds (0 disables auto-lock). */
  readonly idleLockMs?: number | undefined
  /** Optional custom shift-handoff authentication handler (defaults to AIS token sign-in). */
  readonly onSwitchOperator?:
    | ((creds: { readonly userId: string; readonly password: string }) => Promise<EnterpriseOne>)
    | undefined
  /** Optional stable device ID used for deterministic Mode A canary rollout rings & fleet diagnostics. */
  readonly deviceId?: string | undefined
  /** Optional GPS location provider override (defaults to `expo-location`). */
  readonly onCaptureLocation?: (() => Promise<GeoPoint | undefined>) | undefined
  /** Optional CSV/spreadsheet picker override (defaults to `expo-document-picker`). */
  readonly onImportSpreadsheet?: (() => Promise<SpreadsheetImportResult | undefined>) | undefined
  /** Optional native UBE PDF share/viewer override (defaults to `expo-sharing`). */
  readonly onSharePdf?: ((fileName: string, dataUri: string) => void | Promise<void>) | undefined
  /** Optional biometric/FaceID unlock override (defaults to `expo-local-authentication`). */
  readonly onBiometricUnlock?: (() => Promise<BiometricAuthResult>) | undefined
  /** Optional handler invoked when IT exports a PII-redacted diagnostics JSON bundle. */
  readonly onExportDiagnosticsBundle?: ((bundleJson: string) => void | Promise<void>) | undefined
  /** Optional host-owned operating context (branchPlant, authorizedBranches, entitlements). */
  readonly operatingContext?: HostOperatingContext | undefined
}

interface TokenCreds {
  readonly baseUrl: string
  readonly username: string
  readonly password: string
  readonly environment: string
}

interface OidcCreds {
  readonly baseUrl: string
  readonly accessToken: string
  readonly userId: string
  readonly environment: string
}

interface SignInPanelProps {
  readonly defaultBaseUrl: string
  readonly lockServerUrl: boolean
  readonly defaultEnvironment: string
  readonly oidcConfig: AndroidOidcConfig | undefined
  readonly busy: boolean
  readonly error: string | undefined
  readonly onTokenSignIn: (creds: TokenCreds) => void
  readonly onOidcSignIn: (creds: OidcCreds) => void
  readonly onOidcPkceSignIn: (params: {
    readonly baseUrl: string
    readonly environment: string
  }) => void
  readonly onLaunchDemo: () => void
}

function renderSignInNotices(
  lockServerUrl: boolean,
  oidcConfig: AndroidOidcConfig | undefined,
  error: string | undefined,
): ReactNode {
  return (
    <>
      {lockServerUrl || oidcConfig !== undefined ? (
        <Notice
          message="Connection and sign-in policy are managed by your organization."
          testID="signin-mdm-managed"
          title="Managed Device Policy Active"
          tone="info"
        />
      ) : null}
      {error ? (
        <Notice message={error} testID="signin-error" title="Sign in failed" tone="danger" />
      ) : null}
    </>
  )
}

function SignInScreen({
  defaultBaseUrl,
  lockServerUrl,
  defaultEnvironment,
  oidcConfig,
  busy,
  error,
  onTokenSignIn,
  onOidcSignIn,
  onOidcPkceSignIn,
  onLaunchDemo,
}: SignInPanelProps) {
  const [authMode, setAuthMode] = useState<AuthMode>('token')
  const [baseUrl, setBaseUrl] = useState(defaultBaseUrl)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [environment, setEnvironment] = useState(defaultEnvironment)
  const [bearerToken, setBearerToken] = useState('')

  useEffect(() => {
    if (defaultBaseUrl !== '' && (baseUrl === '' || lockServerUrl)) {
      setBaseUrl(defaultBaseUrl)
    }
  }, [baseUrl, defaultBaseUrl, lockServerUrl])

  useEffect(() => {
    if (defaultEnvironment !== '' && environment === '') {
      setEnvironment(defaultEnvironment)
    }
  }, [defaultEnvironment, environment])

  const effectiveUrl = lockServerUrl ? defaultBaseUrl : baseUrl.trim()

  const handleSubmit = () => {
    if (authMode === 'oidc') {
      onOidcSignIn({
        baseUrl: effectiveUrl,
        accessToken: bearerToken.trim(),
        userId: username.trim() || 'OIDC_USER',
        environment: environment.trim(),
      })
      return
    }
    onTokenSignIn({
      baseUrl: effectiveUrl,
      username: username.trim(),
      password,
      environment: environment.trim(),
    })
  }

  return (
    <WorkflowFrame subtitle="JD Edwards EnterpriseOne Handheld" title="Rondo Player Sign In">
      {renderSignInNotices(lockServerUrl, oidcConfig, error)}
      <Surface>
        {oidcConfig !== undefined ? (
          <FullWidthActions>
            <NativeButton
              busy={busy}
              busyLabel="Launching SSO…"
              fullWidth
              label="Sign In with SSO (OIDC)"
              onPress={() =>
                onOidcPkceSignIn({ baseUrl: effectiveUrl, environment: environment.trim() })
              }
              testID="signin-oidc-sso"
              variant="filled"
            />
          </FullWidthActions>
        ) : null}
        <FilterBar
          onChange={(val) => setAuthMode(val === 'oidc' ? 'oidc' : 'token')}
          options={[
            { value: 'token', label: 'JDE AIS Login' },
            { value: 'oidc', label: 'OAuth / OIDC Token' },
          ]}
          testID="signin-mode-bar"
          value={authMode}
        />
        <NativeTextField
          editable={!lockServerUrl}
          help={lockServerUrl ? 'Managed by IT device policy.' : undefined}
          label="AIS Server URL (HTTPS)"
          onChangeText={setBaseUrl}
          placeholder="https://ais.example.com"
          required
          testID="signin-url"
          value={effectiveUrl}
        />
        <NativeTextField
          label="JDE User ID"
          onChangeText={setUsername}
          placeholder="Enter EnterpriseOne user ID"
          required
          testID="signin-user"
          value={username}
        />
        {authMode === 'token' ? (
          <NativeTextField
            label="Password"
            onChangeText={setPassword}
            placeholder="Enter password"
            required
            secureTextEntry
            testID="signin-password"
            value={password}
          />
        ) : (
          <NativeTextField
            label="OIDC Bearer Access Token"
            onChangeText={setBearerToken}
            placeholder="Paste OAuth 2.0 / OIDC JWT"
            required
            secureTextEntry
            testID="signin-bearer"
            value={bearerToken}
          />
        )}
        <NativeTextField
          label="Environment (Optional)"
          onChangeText={setEnvironment}
          placeholder="e.g. JPD920"
          testID="signin-env"
          value={environment}
        />
        <FullWidthActions>
          <NativeButton
            busy={busy}
            busyLabel="Signing in…"
            fullWidth
            label="Sign In to JD Edwards"
            onPress={handleSubmit}
            testID="signin-submit"
            variant={oidcConfig ? 'tonal' : 'filled'}
          />
          <NativeButton
            disabled={busy}
            fullWidth
            label="Open Offline Demo Mode"
            onPress={onLaunchDemo}
            testID="signin-demo"
            variant="tonal"
          />
        </FullWidthActions>
      </Surface>
    </WorkflowFrame>
  )
}

function nextThemeMode(current: NativeThemeMode): NativeThemeMode {
  if (current === 'light') {
    return 'dark'
  }
  return current === 'dark' ? 'high-contrast' : 'light'
}

function themeModeLabel(mode: NativeThemeMode): string {
  if (mode === 'dark') {
    return 'Dark'
  }
  return mode === 'high-contrast' ? 'Contrast' : 'Light'
}

function renderLauncherHeaderActions(options: {
  readonly alertCount: number
  readonly loading: boolean
  readonly themeMode: NativeThemeMode
  readonly onCycleTheme: () => void
  readonly onOpenAlerts: () => void
  readonly onOpenDiagnostics: () => void
  readonly onOpenShiftHandoff: () => void
  readonly onOpenPrinterSetup: () => void
  readonly onRefresh: () => void
}): ReactNode {
  return (
    <View style={styles.headerActions}>
      <NativeButton
        compact
        label={themeModeLabel(options.themeMode)}
        onPress={options.onCycleTheme}
        testID="launcher-theme"
        variant="text"
      />
      <NativeButton
        compact
        label={options.alertCount > 0 ? `Alerts (${options.alertCount})` : 'Alerts'}
        onPress={options.onOpenAlerts}
        testID="launcher-alerts"
        variant="text"
      />
      <NativeButton
        compact
        label="Diag"
        onPress={options.onOpenDiagnostics}
        testID="launcher-diagnostics"
        variant="text"
      />
      <NativeButton
        compact
        label="Shift"
        onPress={options.onOpenShiftHandoff}
        testID="launcher-shift"
        variant="text"
      />
      <NativeButton
        compact
        label="Printer"
        onPress={options.onOpenPrinterSetup}
        testID="launcher-printer"
        variant="text"
      />
      <NativeButton
        busy={options.loading}
        compact
        label="Refresh"
        onPress={options.onRefresh}
        testID="launcher-refresh"
        variant="text"
      />
    </View>
  )
}

function renderUnqualifiedWritesNotice(enabled: boolean): ReactNode {
  if (!enabled) {
    return null
  }
  return (
    <Notice
      message="Device storage is not qualified for durable writes. An administrator enabled unqualified writes for this deployment."
      testID="unqualified-writes-notice"
      title="Unqualified writes enabled"
      tone="warning"
    />
  )
}

function LauncherScreen({
  enterpriseOne,
  stacks,
  skippedCount,
  warning,
  trustError,
  loading,
  scannerKind,
  printerSummary,
  alertCount,
  themeMode,
  demoMode,
  allowUnqualifiedWrites,
  onCycleTheme,
  onOpenAlerts,
  onOpenDiagnostics,
  onOpenPrinterSetup,
  onOpenShiftHandoff,
  onSelectStack,
  onRefresh,
  onSignOut,
}: {
  readonly enterpriseOne: EnterpriseOne
  readonly stacks: readonly StackSpec[]
  readonly skippedCount: number
  readonly warning: string | undefined
  readonly trustError: string | undefined
  readonly loading: boolean
  readonly scannerKind: string
  readonly printerSummary: string
  readonly alertCount: number
  readonly themeMode: NativeThemeMode
  readonly demoMode: boolean
  readonly allowUnqualifiedWrites: boolean
  readonly onCycleTheme: () => void
  readonly onOpenAlerts: () => void
  readonly onOpenDiagnostics: () => void
  readonly onOpenPrinterSetup: () => void
  readonly onOpenShiftHandoff: () => void
  readonly onSelectStack: (spec: StackSpec) => void
  readonly onRefresh: () => void
  readonly onSignOut: () => void
}) {
  const [search, setSearch] = useState('')
  const needle = search.trim().toLowerCase()
  const visible =
    needle === ''
      ? stacks
      : stacks.filter(
          (s) =>
            s.meta.title.toLowerCase().includes(needle) ||
            (s.meta.subtitle ?? '').toLowerCase().includes(needle),
        )

  const contextItems = [
    { label: 'User', value: enterpriseOne.user.userId },
    ...(enterpriseOne.user.environment
      ? [{ label: 'Env', value: enterpriseOne.user.environment }]
      : []),
    { label: 'Scanner', value: scannerKind },
    { label: 'Printer', value: printerSummary },
  ]

  return (
    <WorkflowFrame
      contextBar={
        <WorkContextBar
          action={{ label: 'Sign Out', onPress: onSignOut }}
          items={contextItems}
          testID="launcher-context"
        />
      }
      headerRight={renderLauncherHeaderActions({
        alertCount,
        loading,
        themeMode,
        onCycleTheme,
        onOpenAlerts,
        onOpenDiagnostics,
        onOpenShiftHandoff,
        onOpenPrinterSetup,
        onRefresh,
      })}
      testID="android-player-launcher"
      title="Rondo Player"
    >
      {trustError ? (
        <Notice
          message={trustError}
          testID="catalog-trust-error"
          title="Catalog trust configuration invalid"
          tone="danger"
        />
      ) : null}
      {demoMode ? (
        <Notice
          message="Demo stacks run locally with simulated data and never connect to JD Edwards."
          testID="demo-mode-notice"
          title="Offline Demo Mode"
          tone="info"
        />
      ) : null}
      {renderUnqualifiedWritesNotice(allowUnqualifiedWrites)}
      {warning ? <Notice message={warning} title="Catalog note" tone="warning" /> : null}
      <NativeTextField
        label="Search Apps"
        onChangeText={setSearch}
        placeholder="Filter warehouse apps"
        testID="launcher-search"
        value={search}
      />
      {visible.length === 0 ? (
        <Surface>
          <NativeText variant="body">
            No Android handheld apps matched your search. Publish a Stack with the Android target
            enabled.
          </NativeText>
        </Surface>
      ) : (
        <View style={styles.listGap}>
          {visible.map((spec) => (
            <RecordRow
              key={spec.meta.id}
              actions={[
                {
                  id: `open-${spec.meta.id}`,
                  label: 'Open App',
                  variant: 'filled',
                  onPress: () => onSelectStack(spec),
                },
              ]}
              badge={{
                label: `${spec.cards.length} card${spec.cards.length === 1 ? '' : 's'}`,
                tone: 'info',
              }}
              subtitle={spec.meta.subtitle}
              testID={`launcher-app-${spec.meta.id}`}
              title={spec.meta.title}
            />
          ))}
        </View>
      )}
      {skippedCount > 0 ? (
        <NativeText variant="meta">
          {`${skippedCount} desktop-only E1 Stack${skippedCount === 1 ? '' : 's'} hidden on handheld.`}
        </NativeText>
      ) : null}
    </WorkflowFrame>
  )
}

interface PlayerScreenParams {
  readonly booting: boolean
  readonly authBusy: boolean
  readonly authError: string | undefined
  readonly config: AndroidManagedConfig
  readonly enterpriseOne: EnterpriseOne | undefined
  readonly activeStack: StackSpec | undefined
  readonly operatingContext: HostOperatingContext
  readonly onSwitchBranchPlant: (branchPlant: string) => void
  readonly stacks: readonly StackSpec[]
  readonly skippedCount: number
  readonly catalogWarning: string | undefined
  readonly catalogTrustError: string | undefined
  readonly catalogLoading: boolean
  readonly runtimeEnv: StackRuntimeEnv
  readonly scanner: ScannerDriver
  readonly photoDriver: PhotoCaptureDriver | undefined
  readonly isOnline: boolean
  readonly printerSummary: string
  readonly alertCount: number
  readonly themeMode: NativeThemeMode
  readonly demoMode: boolean
  readonly allowUnqualifiedWrites: boolean
  readonly onCycleTheme: () => void
  readonly onOperatorActivity: () => void
  readonly onOpenAlerts: () => void
  readonly onOpenDiagnostics: () => void
  readonly onOpenPrinterSetup: () => void
  readonly onOpenShiftHandoff: () => void
  readonly onRequestCameraScan: (onScanned: (barcode: string) => void) => void
  readonly onCaptureLocation: () => Promise<GeoPoint | undefined>
  readonly onImportSpreadsheet: () => Promise<SpreadsheetImportResult | undefined>
  readonly onSharePdf: (fileName: string, dataUri: string) => void | Promise<void>
  readonly onTokenSignIn: (creds: TokenCreds) => void
  readonly onOidcSignIn: (creds: OidcCreds) => void
  readonly onOidcPkceSignIn: (params: {
    readonly baseUrl: string
    readonly environment: string
  }) => void
  readonly onLaunchDemo: () => void
  readonly onSelectStack: (spec: StackSpec) => void
  readonly onCloseStack: () => void
  readonly onRefreshCatalog: () => void
  readonly onSignOut: () => void
}

function renderPlayerScreen(params: PlayerScreenParams): ReactNode {
  if (params.booting) {
    return (
      <DraftStatusScreen
        message="Checking saved EnterpriseOne session…"
        title="Starting Rondo Player"
        tone="info"
      />
    )
  }
  if (params.enterpriseOne === undefined) {
    return (
      <SignInScreen
        busy={params.authBusy}
        defaultBaseUrl={params.config.aisBaseUrl}
        defaultEnvironment={params.config.defaultEnvironment ?? ''}
        error={params.authError}
        lockServerUrl={params.config.lockServerUrl}
        oidcConfig={params.config.oidc}
        onLaunchDemo={params.onLaunchDemo}
        onOidcPkceSignIn={params.onOidcPkceSignIn}
        onOidcSignIn={params.onOidcSignIn}
        onTokenSignIn={params.onTokenSignIn}
      />
    )
  }
  if (params.activeStack !== undefined) {
    const capture = params.photoDriver
    return (
      <View style={styles.stackScreen}>
        {params.demoMode ? (
          <Notice
            message="Demo stacks run locally with simulated data and never connect to JD Edwards."
            testID="demo-mode-notice"
            title="Offline Demo Mode"
            tone="info"
          />
        ) : null}
        {renderUnqualifiedWritesNotice(params.allowUnqualifiedWrites)}
        <NativeStackRenderer
          enterpriseOne={params.enterpriseOne}
          isOnline={params.isOnline}
          onBack={params.onCloseStack}
          onCaptureLocation={params.onCaptureLocation}
          onCapturePhoto={capture ? () => capture.capturePhoto() : undefined}
          onImportSpreadsheet={async () => {
            const picked = await params.onImportSpreadsheet()
            return picked?.rows
          }}
          onRequestCameraScan={params.onRequestCameraScan}
          onSharePdf={params.onSharePdf}
          onStateChange={params.onOperatorActivity}
          onSwitchBranchPlant={params.onSwitchBranchPlant}
          operatingContext={params.operatingContext}
          runtimeEnv={params.runtimeEnv}
          scanner={{
            scannerMode: params.scanner.scannerMode,
            onExternalScan: (listener) => params.scanner.subscribe((evt) => listener(evt.barcode)),
            onHardwareKey: subscribeHardwareKeys,
          }}
          spec={params.activeStack}
        />
      </View>
    )
  }
  return (
    <LauncherScreen
      alertCount={params.alertCount}
      allowUnqualifiedWrites={params.allowUnqualifiedWrites}
      demoMode={params.demoMode}
      enterpriseOne={params.enterpriseOne}
      loading={params.catalogLoading}
      onOpenAlerts={params.onOpenAlerts}
      onOpenDiagnostics={params.onOpenDiagnostics}
      onOpenPrinterSetup={params.onOpenPrinterSetup}
      onOpenShiftHandoff={params.onOpenShiftHandoff}
      onRefresh={params.onRefreshCatalog}
      onSelectStack={params.onSelectStack}
      onSignOut={params.onSignOut}
      printerSummary={params.printerSummary}
      scannerKind={params.scanner.kind}
      skippedCount={params.skippedCount}
      stacks={params.stacks}
      themeMode={params.themeMode}
      onCycleTheme={params.onCycleTheme}
      trustError={params.catalogTrustError}
      warning={params.catalogWarning}
    />
  )
}

function useAndroidScanner(
  provided: ScannerDriver | undefined,
  preset: AndroidManagedConfig['scannerPreset'],
): ScannerDriver {
  const scanner = useMemo(() => provided ?? createScannerDriver(preset), [provided, preset])
  useEffect(() => {
    if (preset === 'zebra-datawedge') {
      void provisionZebraDataWedgeProfile().catch(() => undefined)
      return undefined
    }
    if (preset === 'honeywell-intent') {
      void claimHoneywellScanner().catch(() => undefined)
      return () => {
        void releaseHoneywellScanner().catch(() => undefined)
      }
    }
    return undefined
  }, [preset])
  useEffect(() => {
    if (provided !== undefined) {
      return undefined
    }
    return () => scanner.dispose()
  }, [provided, scanner])
  return scanner
}

function useManagedAppConfig(
  defaultAisBaseUrl: string,
  managedConfig: Partial<AndroidManagedConfig> | undefined,
  catalogConfig: StackCatalogConfig | undefined,
  appExtra: unknown,
): { readonly config: AndroidManagedConfig; readonly loaded: boolean } {
  const initial = useMemo(
    () =>
      parseAndroidManagedConfig(appExtra, {
        aisBaseUrl: defaultAisBaseUrl,
        catalogConfig,
        ...managedConfig,
      }),
    [appExtra, catalogConfig, defaultAisBaseUrl, managedConfig],
  )
  const [state, setState] = useState<{
    readonly config: AndroidManagedConfig
    readonly loaded: boolean
  }>({ config: initial, loaded: false })
  useEffect(() => {
    let cancelled = false
    void readAndroidManagedConfig({
      fallback: initial,
      ...(appExtra !== undefined ? { appExtra } : {}),
    }).then((loaded) => {
      if (!cancelled) {
        setState({ config: loaded, loaded: true })
      }
    })
    return () => {
      cancelled = true
    }
  }, [appExtra, initial])
  return state
}

function useAndroidPlayerBootstrap(options: {
  readonly ready: boolean
  readonly initialEnterpriseOne: EnterpriseOne | undefined
  readonly initialStacks: readonly StackSpec[] | undefined
  readonly secureStore: SecureKeyValueStore | undefined
  readonly onSessionLoaded: (e1: EnterpriseOne, stored?: StoredAndroidSession) => Promise<void>
  readonly onSessionExpired: (error: AisSessionExpiredError) => void
  readonly onBootComplete: () => void
}): void {
  const {
    ready,
    initialEnterpriseOne,
    initialStacks,
    secureStore,
    onSessionLoaded,
    onSessionExpired,
    onBootComplete,
  } = options
  useEffect(() => {
    if (!ready) {
      return undefined
    }
    if (initialEnterpriseOne !== undefined) {
      if (initialStacks === undefined) {
        void onSessionLoaded(initialEnterpriseOne)
      }
      return undefined
    }
    let cancelled = false
    void loadStoredAndroidSession(secureStore)
      .then(async (stored: StoredAndroidSession | undefined) => {
        if (cancelled || stored === undefined) {
          return
        }
        const connected = connectSessionToEnterpriseOne(stored, {
          store: secureStore,
          onSessionExpired,
        })
        await onSessionLoaded(connected, stored)
      })
      .finally(() => {
        if (!cancelled) {
          onBootComplete()
        }
      })
    return () => {
      cancelled = true
    }
  }, [initialEnterpriseOne, initialStacks, ready, secureStore])
}

function renderActiveReauthSheet(options: {
  readonly enterpriseOne: EnterpriseOne | undefined
  readonly storedSession: StoredAndroidSession | undefined
  readonly config: AndroidManagedConfig
  readonly reauthReason: string | undefined
  readonly reauthBusy: boolean
  readonly reauthError: string | undefined
  readonly secureStore: SecureKeyValueStore | undefined
  readonly onOidcLaunchAuth: OidcPkceSignInRequest['launchAuth'] | undefined
  readonly onReauthenticate: AndroidPlayerAppProps['onReauthenticate']
  readonly onSessionExpired: (error: AisSessionExpiredError) => void
  readonly runInlineReauth: (
    task: () => Promise<{
      readonly enterpriseOne: EnterpriseOne
      readonly session?: StoredAndroidSession | undefined
    }>,
  ) => Promise<{ readonly ok: boolean; readonly error?: string | undefined }>
  readonly onSignOut: () => void
  readonly onDismiss: () => void
}): ReactNode {
  const { enterpriseOne, storedSession, config, onReauthenticate, secureStore, runInlineReauth } =
    options
  if (enterpriseOne === undefined) {
    return null
  }
  const baseUrl = storedSession?.baseUrl ?? config.aisBaseUrl
  const oidc = config.oidc
  const submitSso =
    oidc !== undefined
      ? () =>
          void runInlineReauth(async () =>
            onReauthenticate
              ? { enterpriseOne: await onReauthenticate({ mode: 'oidc' }) }
              : await signInWithOidcPkce(
                  {
                    baseUrl,
                    oidc,
                    environment: enterpriseOne.user.environment,
                    role: enterpriseOne.user.role,
                    launchAuth: options.onOidcLaunchAuth,
                  },
                  secureStore,
                  { onSessionExpired: options.onSessionExpired },
                ),
          )
      : undefined

  return (
    <InlineReauthSheet
      authMode={storedSession?.mode ?? 'token'}
      baseUrl={baseUrl}
      busy={options.reauthBusy}
      environment={enterpriseOne.user.environment}
      error={options.reauthError}
      oidcConfig={oidc}
      onDismiss={options.onDismiss}
      onSignOut={options.onSignOut}
      onSubmitOidcSso={submitSso}
      onSubmitPassword={(password) =>
        void runInlineReauth(async () =>
          onReauthenticate
            ? { enterpriseOne: await onReauthenticate({ mode: 'token', password }) }
            : await signInWithAisToken(
                {
                  baseUrl,
                  username: enterpriseOne.user.userId,
                  password,
                  environment: enterpriseOne.user.environment,
                  role: enterpriseOne.user.role,
                  deviceName: storedSession?.deviceName,
                },
                secureStore,
                { onSessionExpired: options.onSessionExpired },
              ),
        )
      }
      open={options.reauthReason !== undefined}
      reason={options.reauthReason ?? ''}
      userId={enterpriseOne.user.userId}
    />
  )
}

function buildPlayerSignInHandlers(options: {
  readonly config: AndroidManagedConfig
  readonly secureStore: SecureKeyValueStore | undefined
  readonly onOidcLaunchAuth: OidcPkceSignInRequest['launchAuth'] | undefined
  readonly onSessionExpired: (error: AisSessionExpiredError) => void
  readonly runAuthFlow: (
    task: () => Promise<{
      readonly session: StoredAndroidSession
      readonly enterpriseOne: EnterpriseOne
    }>,
    fallbackMsg: string,
  ) => Promise<void>
}) {
  const { config, secureStore, onOidcLaunchAuth, onSessionExpired, runAuthFlow } = options
  return {
    onTokenSignIn: (creds: TokenCreds) =>
      void runAuthFlow(
        () =>
          signInWithAisToken(
            {
              baseUrl: creds.baseUrl,
              username: creds.username,
              password: creds.password,
              environment: creds.environment || undefined,
              role: config.defaultRole,
            },
            secureStore,
            { onSessionExpired },
          ),
        'Unable to sign in to JD Edwards.',
      ),
    onOidcSignIn: (creds: OidcCreds) =>
      void runAuthFlow(
        () =>
          signInWithOidcBearer(
            {
              baseUrl: creds.baseUrl,
              accessToken: creds.accessToken,
              user: {
                userId: creds.userId,
                ...(creds.environment ? { environment: creds.environment } : {}),
              },
            },
            secureStore,
            { onSessionExpired },
          ),
        'Unable to apply OIDC session.',
      ),
    onOidcPkceSignIn: ({
      baseUrl,
      environment,
    }: {
      readonly baseUrl: string
      readonly environment: string
    }) => {
      const oidc = config.oidc
      if (oidc === undefined) {
        return
      }
      void runAuthFlow(
        () =>
          signInWithOidcPkce(
            {
              baseUrl,
              oidc,
              environment: environment || undefined,
              role: config.defaultRole,
              launchAuth: onOidcLaunchAuth,
            },
            secureStore,
            { onSessionExpired },
          ),
        'Unable to complete SSO sign-in.',
      )
    },
  }
}

function useCatalogState(
  initialStacks: readonly StackSpec[] | undefined,
  catalogConfig: StackCatalogConfig | undefined,
  deviceId: string,
  trust: {
    readonly manifest: AndroidManagedConfig['trustManifest'] | undefined
    readonly manifestError: string | undefined
  },
) {
  const [stacks, setStacks] = useState<readonly StackSpec[]>(initialStacks ?? [])
  const [skippedCount, setSkippedCount] = useState(0)
  const [catalogWarning, setCatalogWarning] = useState<string | undefined>(undefined)
  const [catalogTrustError, setCatalogTrustError] = useState<string | undefined>(undefined)
  const [catalogLoading, setCatalogLoading] = useState(false)

  const refreshCatalog = async (e1: EnterpriseOne) => {
    setCatalogLoading(true)
    try {
      const catalogLoad = await loadAndroidJdeCatalogWithTrust(e1, {
        config: catalogConfig,
        deviceId,
        manifest: trust.manifest,
        manifestError: trust.manifestError,
      })
      if (catalogLoad.status === 'refused') {
        setStacks([])
        setSkippedCount(0)
        setCatalogWarning(undefined)
        setCatalogTrustError(catalogLoad.error)
        return
      }
      setCatalogTrustError(undefined)
      const result = catalogLoad.result
      setStacks(result.stacks)
      setSkippedCount(result.skippedCount)
      setCatalogWarning(result.warning)
    } finally {
      setCatalogLoading(false)
    }
  }

  return {
    stacks,
    skippedCount,
    catalogWarning,
    catalogTrustError,
    catalogLoading,
    setStacks,
    setSkippedCount,
    setCatalogWarning,
    setCatalogTrustError,
    refreshCatalog,
  }
}

function useDemoCatalogActions(options: {
  readonly catalog: ReturnType<typeof useCatalogState>
  readonly demoMode: boolean
  readonly setAuthError: (error: string | undefined) => void
  readonly setDemoMode: (mode: boolean) => void
  readonly setRawEnterpriseOne: (e1: EnterpriseOne | undefined) => void
  readonly setStoredSession: (session: StoredAndroidSession | undefined) => void
}): {
  readonly handleLaunchDemo: () => void
  readonly refreshCatalog: (e1: EnterpriseOne) => Promise<void>
} {
  const { catalog, demoMode, setAuthError, setDemoMode, setRawEnterpriseOne, setStoredSession } =
    options

  const handleLaunchDemo = () => {
    setAuthError(undefined)
    setStoredSession(undefined)
    setDemoMode(true)
    setRawEnterpriseOne(createDemoAndroidEnterpriseOne())
    catalog.setStacks(createDemoAndroidStacks())
    catalog.setSkippedCount(0)
    catalog.setCatalogTrustError(undefined)
    catalog.setCatalogWarning(undefined)
  }

  const refreshCatalog = async (e1: EnterpriseOne) => {
    if (demoMode) {
      catalog.setStacks(createDemoAndroidStacks())
      catalog.setSkippedCount(0)
      catalog.setCatalogWarning(undefined)
      return
    }
    await catalog.refreshCatalog(e1)
  }

  return { handleLaunchDemo, refreshCatalog }
}

function useAndroidHostLifecycle(options: {
  readonly enterpriseOne: EnterpriseOne | undefined
  readonly catalogConfig: StackCatalogConfig | undefined
  readonly initialOperatingContext: HostOperatingContext | undefined
  readonly onSessionRenewed: (
    enterpriseOne: EnterpriseOne,
    session: StoredAndroidSession | undefined,
    identityChanged: boolean,
  ) => void
}) {
  const hostControllerRef = useRef<StackHostController | undefined>(undefined)
  const authCoordinatorRef = useRef(createSingleFlightAuthCoordinator())
  const lastAuthErrorRef = useRef<string | undefined>(undefined)
  const [operatingContext, setOperatingContext] = useState<HostOperatingContext>(
    options.initialOperatingContext ?? {},
  )
  const [reauthReason, setReauthReason] = useState<string | undefined>(undefined)
  const [reauthBusy, setReauthBusy] = useState(false)
  const [reauthError, setReauthError] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (options.enterpriseOne === undefined) {
      hostControllerRef.current?.dispose()
      hostControllerRef.current = undefined
      return
    }
    if (hostControllerRef.current === undefined) {
      hostControllerRef.current = createStackHostController({
        mode: 'catalog',
        enterpriseOne: options.enterpriseOne,
        catalogConfig: options.catalogConfig,
        operatingContext,
      })
    }
  }, [operatingContext, options.catalogConfig, options.enterpriseOne])

  const handleSessionExpired = (error: AisSessionExpiredError) => {
    hostControllerRef.current?.notifySessionExpired(error.message)
    setReauthError(undefined)
    setReauthReason(error.message)
  }

  const runInlineReauth = async (
    task: () => Promise<{
      readonly enterpriseOne: EnterpriseOne
      readonly session?: StoredAndroidSession | undefined
    }>,
  ): Promise<{ readonly ok: boolean; readonly error?: string | undefined }> => {
    setReauthBusy(true)
    setReauthError(undefined)
    try {
      let threw = false
      let taskError: unknown
      const renewedOk = await authCoordinatorRef.current.handleHttp444(async () => {
        try {
          const renewed = await task()
          const prevEpoch = hostControllerRef.current?.getSnapshot().scopeEpoch ?? 0
          hostControllerRef.current?.completeReauth(renewed.enterpriseOne)
          const nextSnap = hostControllerRef.current?.getSnapshot()
          const nextEpoch = nextSnap?.scopeEpoch ?? 0
          if (nextSnap?.operatingContext !== undefined) {
            setOperatingContext(nextSnap.operatingContext)
          }
          options.onSessionRenewed(renewed.enterpriseOne, renewed.session, nextEpoch !== prevEpoch)
          setReauthReason(undefined)
          lastAuthErrorRef.current = undefined
          return true
        } catch (err: unknown) {
          threw = true
          taskError = err
          lastAuthErrorRef.current = err instanceof Error ? err.message : 'Unable to renew session.'
          throw err
        }
      })
      if (threw) {
        throw taskError
      }
      if (!renewedOk) {
        throw new Error(lastAuthErrorRef.current ?? 'Unable to renew session.')
      }
      return { ok: true }
    } catch (caught: unknown) {
      const message = caught instanceof Error ? caught.message : 'Unable to renew session.'
      setReauthError(message)
      return { ok: false, error: message }
    } finally {
      setReauthBusy(false)
    }
  }

  const switchBranchPlant = (branchPlant: string): boolean => {
    const ok = hostControllerRef.current?.switchBranchPlant(branchPlant) ?? true
    if (ok) {
      const nextCtx = hostControllerRef.current?.getSnapshot().operatingContext
      setOperatingContext(nextCtx ?? ((prev) => ({ ...prev, branchPlant: branchPlant.trim() })))
    }
    return ok
  }

  const resetLifecycle = () => {
    hostControllerRef.current?.dispose()
    hostControllerRef.current = undefined
    setReauthReason(undefined)
    setReauthError(undefined)
  }

  return {
    operatingContext,
    reauthReason,
    reauthBusy,
    reauthError,
    setReauthReason,
    handleSessionExpired,
    runInlineReauth,
    switchBranchPlant,
    resetLifecycle,
  }
}

function useAndroidPlayerController(props: AndroidPlayerAppProps) {
  const managed = useManagedAppConfig(
    props.defaultAisBaseUrl ?? '',
    props.managedConfig,
    props.catalogConfig,
    props.appExtra,
  )
  const config = managed.config
  const scanner = useAndroidScanner(props.scanner, config.scannerPreset)
  const feedback = useMemo(
    () => props.feedback ?? createAndroidOperatorFeedback(),
    [props.feedback],
  )
  const effectiveDeviceId = props.deviceId?.trim() || 'e1-android-device'
  const telemetry = useMemo(() => createFleetTelemetryCollector(), [])
  const catalog = useCatalogState(
    props.initialStacks,
    config.catalogConfig ?? props.catalogConfig,
    effectiveDeviceId,
    {
      manifest: config.trustManifest,
      manifestError: config.trustManifestError,
    },
  )
  const [booting, setBooting] = useState(props.initialEnterpriseOne === undefined)
  const [authBusy, setAuthBusy] = useState(false)
  const [authError, setAuthError] = useState<string | undefined>(undefined)
  const [storedSession, setStoredSession] = useState<StoredAndroidSession | undefined>(undefined)
  const [rawEnterpriseOne, setRawEnterpriseOne] = useState<EnterpriseOne | undefined>(
    props.initialEnterpriseOne,
  )
  const [activeStack, setActiveStack] = useState<StackSpec | undefined>(undefined)
  const [demoMode, setDemoMode] = useState(false)
  const lifecycle = useAndroidHostLifecycle({
    enterpriseOne: rawEnterpriseOne,
    catalogConfig: config.catalogConfig ?? props.catalogConfig,
    initialOperatingContext: props.operatingContext,
    onSessionRenewed: (nextE1, nextSession, identityChanged) => {
      if (nextSession !== undefined) {
        setStoredSession(nextSession)
      }
      if (identityChanged) {
        setActiveStack(undefined)
      }
      setRawEnterpriseOne(nextE1)
    },
  })
  const enterpriseOne = useMemo(
    () =>
      rawEnterpriseOne
        ? instrumentEnterpriseOneTelemetry(
            observeEnterpriseOneExpiry(rawEnterpriseOne, lifecycle.handleSessionExpired),
            telemetry,
          )
        : undefined,
    [lifecycle.handleSessionExpired, rawEnterpriseOne, telemetry],
  )

  useAndroidPlayerBootstrap({
    ready: managed.loaded,
    initialEnterpriseOne: props.initialEnterpriseOne,
    initialStacks: props.initialStacks,
    secureStore: props.secureStore,
    onSessionExpired: lifecycle.handleSessionExpired,
    onSessionLoaded: async (e1, stored) => {
      setStoredSession(stored)
      setDemoMode(false)
      setRawEnterpriseOne(e1)
      await catalog.refreshCatalog(e1)
    },
    onBootComplete: () => setBooting(false),
  })

  const runAuthFlow = async (
    task: () => Promise<{
      readonly session: StoredAndroidSession
      readonly enterpriseOne: EnterpriseOne
    }>,
    fallbackMsg: string,
  ) => {
    setAuthBusy(true)
    setAuthError(undefined)
    try {
      const signedIn = await task()
      setStoredSession(signedIn.session)
      setDemoMode(false)
      setRawEnterpriseOne(signedIn.enterpriseOne)
      lifecycle.setReauthReason(undefined)
      await catalog.refreshCatalog(signedIn.enterpriseOne)
    } catch (caught: unknown) {
      setAuthError(caught instanceof Error ? caught.message : fallbackMsg)
    } finally {
      setAuthBusy(false)
    }
  }

  const openAuthorizedStack = (stack: StackSpec) => {
    if (!isStackEntitled(stack.meta.requiredEntitlements, lifecycle.operatingContext)) {
      catalog.setCatalogWarning(
        `Access denied for "${stack.meta.title}": missing required workflow entitlement.`,
      )
      return
    }
    setActiveStack(stack)
  }

  const handleSignOut = () => {
    lifecycle.resetLifecycle()
    setActiveStack(undefined)
    setDemoMode(false)
    setRawEnterpriseOne(undefined)
    setStoredSession(undefined)
    catalog.setStacks([])
    catalog.setCatalogTrustError(undefined)
    void clearStoredAndroidSession(props.secureStore)
  }

  const { handleLaunchDemo, refreshCatalog } = useDemoCatalogActions({
    catalog,
    demoMode,
    setAuthError,
    setDemoMode,
    setRawEnterpriseOne,
    setStoredSession,
  })

  return {
    config,
    scanner,
    feedback,
    telemetry,
    deviceId: effectiveDeviceId,
    booting,
    authBusy,
    authError,
    storedSession,
    enterpriseOne,
    ...lifecycle,
    stacks: catalog.stacks,
    skippedCount: catalog.skippedCount,
    catalogWarning: catalog.catalogWarning,
    catalogTrustError: catalog.catalogTrustError,
    catalogLoading: catalog.catalogLoading,
    activeStack,
    setActiveStack,
    openAuthorizedStack,
    demoMode,
    refreshCatalog,
    runAuthFlow,
    handleSignOut,
    handleLaunchDemo,
  }
}

function useDeviceConnectivity(options: {
  readonly controlledOnline: boolean | undefined
  readonly aisBaseUrl: string
  readonly demoMode: boolean
  readonly nativeModule: NativeConnectivityModule | undefined
  readonly fetchFn: typeof fetch | undefined
}): boolean {
  const { controlledOnline, aisBaseUrl, demoMode, nativeModule, fetchFn } = options
  const [detectedOnline, setDetectedOnline] = useState(true)
  useEffect(() => {
    if (controlledOnline !== undefined) {
      return undefined
    }
    return subscribeNativeConnectivity(setDetectedOnline, {
      aisBaseUrl: demoMode ? undefined : aisBaseUrl,
      nativeModule,
      fetch: fetchFn,
    })
  }, [aisBaseUrl, controlledOnline, demoMode, fetchFn, nativeModule])
  return controlledOnline ?? detectedOnline
}

function useAndroidPrinterRuntime(options: {
  readonly providedRuntimeEnv: StackRuntimeEnv | undefined
  readonly providedLabelPrinter: LabelPrinterDriver | undefined
  readonly nativePrinterModule: NativeLabelPrinterModule | undefined
  readonly secureStore: SecureKeyValueStore | undefined
  readonly allowUnqualifiedWrites: boolean
  readonly demoMode: boolean
}) {
  const {
    providedRuntimeEnv,
    providedLabelPrinter,
    nativePrinterModule,
    secureStore,
    allowUnqualifiedWrites,
    demoMode,
  } = options
  const [printerSettings, setPrinterSettings] = useState<LabelPrinterSettings | undefined>(
    undefined,
  )
  const settingsRef = useRef<LabelPrinterSettings | undefined>(undefined)
  settingsRef.current = printerSettings

  useEffect(() => {
    let cancelled = false
    void loadLabelPrinterSettings(secureStore).then((loaded) => {
      if (!cancelled && loaded !== undefined) {
        setPrinterSettings(loaded)
      }
    })
    return () => {
      cancelled = true
    }
  }, [secureStore])

  const defaultPrinterDriver = useMemo(
    () =>
      createAndroidLabelPrinterDriver(() => settingsRef.current, {
        nativeModule: nativePrinterModule,
      }),
    [nativePrinterModule],
  )
  const effectivePrinter = providedLabelPrinter ?? defaultPrinterDriver

  const [defaultEnv, setDefaultEnv] = useState<StackRuntimeEnv | undefined>(undefined)
  useEffect(() => {
    if (providedRuntimeEnv !== undefined) {
      return undefined
    }
    let cancelled = false
    void openDefaultAndroidStackRuntimeEnv({ allowUnqualifiedWrites })
      .then((env) => {
        if (!cancelled) {
          setDefaultEnv(env)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [allowUnqualifiedWrites, providedRuntimeEnv])

  const runtimeEnv = useMemo<StackRuntimeEnv>(() => {
    const base = providedRuntimeEnv ?? defaultEnv
    if (base === undefined) {
      return {
        ownerId: 'e1-android-fallback',
        now: () => Date.now(),
        locks: () => undefined,
        storage: () => undefined,
        setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
        clearTimeout: (handle) => globalThis.clearTimeout(handle),
        labelPrinter: effectivePrinter,
        effectMode: demoMode ? 'demo' : 'live',
      }
    }
    return {
      ...base,
      labelPrinter: base.labelPrinter ?? effectivePrinter,
      effectMode: demoMode ? 'demo' : base.effectMode,
    }
  }, [defaultEnv, demoMode, effectivePrinter, providedRuntimeEnv])

  const savePrinter = (next: LabelPrinterSettings) => {
    setPrinterSettings(next)
    void saveLabelPrinterSettings(next, secureStore)
  }

  return { printerSettings, effectivePrinter, runtimeEnv, savePrinter }
}

function useShiftHandoffState(options: {
  readonly enterpriseOne: EnterpriseOne | undefined
  readonly idleLockMs: number | undefined
  readonly activityTick: number
  readonly config: AndroidManagedConfig
  readonly storedSession: StoredAndroidSession | undefined
  readonly secureStore: SecureKeyValueStore | undefined
  readonly onSwitchOperator: AndroidPlayerAppProps['onSwitchOperator']
  readonly onSessionExpired: (error: AisSessionExpiredError) => void
  readonly runInlineReauth: (
    task: () => Promise<{
      readonly enterpriseOne: EnterpriseOne
      readonly session?: StoredAndroidSession | undefined
    }>,
  ) => Promise<{ readonly ok: boolean; readonly error?: string | undefined }>
}) {
  const [shiftOpen, setShiftOpen] = useState(false)
  const [lockedByIdle, setLockedByIdle] = useState(false)
  const [shiftBusy, setShiftBusy] = useState(false)
  const [shiftError, setShiftError] = useState<string | undefined>(undefined)

  useEffect(() => {
    const ms = options.idleLockMs ?? 0
    if (ms <= 0 || options.enterpriseOne === undefined || lockedByIdle) {
      return undefined
    }
    const timer = globalThis.setTimeout(() => {
      setLockedByIdle(true)
      setShiftOpen(true)
    }, ms)
    return () => globalThis.clearTimeout(timer)
  }, [lockedByIdle, options.activityTick, options.enterpriseOne, options.idleLockMs])

  const submitSwitch = async (creds: { readonly userId: string; readonly password: string }) => {
    setShiftBusy(true)
    setShiftError(undefined)
    try {
      const baseUrl = options.storedSession?.baseUrl ?? options.config.aisBaseUrl
      const outcome = await options.runInlineReauth(async () =>
        options.onSwitchOperator
          ? { enterpriseOne: await options.onSwitchOperator(creds) }
          : await signInWithAisToken(
              {
                baseUrl,
                username: creds.userId,
                password: creds.password,
                environment:
                  options.enterpriseOne?.user.environment ?? options.config.defaultEnvironment,
                role: options.enterpriseOne?.user.role ?? options.config.defaultRole,
              },
              options.secureStore,
              { onSessionExpired: options.onSessionExpired },
            ),
      )
      if (!outcome.ok) {
        setShiftError(outcome.error ?? 'Unable to switch operator.')
        return
      }
      setLockedByIdle(false)
      setShiftOpen(false)
    } catch (caught: unknown) {
      setShiftError(caught instanceof Error ? caught.message : 'Unable to switch operator.')
    } finally {
      setShiftBusy(false)
    }
  }

  const unlockWithBiometrics = async (
    authFn: () => Promise<BiometricAuthResult>,
  ): Promise<void> => {
    setShiftBusy(true)
    setShiftError(undefined)
    try {
      const res = await authFn()
      if (!res.ok) {
        setShiftError(res.error ?? 'Biometric unlock failed.')
        return
      }
      setLockedByIdle(false)
      setShiftOpen(false)
    } catch (caught: unknown) {
      setShiftError(caught instanceof Error ? caught.message : 'Biometric unlock failed.')
    } finally {
      setShiftBusy(false)
    }
  }

  return {
    shiftOpen,
    setShiftOpen,
    lockedByIdle,
    shiftBusy,
    shiftError,
    submitSwitch,
    unlockWithBiometrics,
  }
}

function usePlayerAlertsState(
  enterpriseOne: EnterpriseOne | undefined,
  stacks: readonly StackSpec[],
) {
  const [alertsOpen, setAlertsOpen] = useState(false)
  const [alertsBusy, setAlertsBusy] = useState(false)
  const [alertsError, setAlertsError] = useState<string | undefined>(undefined)
  const [watchlistAlerts, setWatchlistAlerts] = useState<readonly WatchlistAlertEvent[]>([])
  const [notifications, setNotifications] = useState<readonly JdeNotificationItem[]>([])

  const rules = useMemo(() => stacks.flatMap((s) => s.meta.watchlistAlerts ?? []), [stacks])

  const refreshAlerts = async () => {
    if (enterpriseOne === undefined) {
      return
    }
    setAlertsBusy(true)
    setAlertsError(undefined)
    try {
      const monitor = createWatchlistAlertMonitor({
        client: enterpriseOne.client,
        watchlists: rules,
        includeNotifications: enterpriseOne.client.callAISService !== undefined,
      })
      const polled = await monitor.pollOnce()
      setWatchlistAlerts(polled.triggeredAlerts)
      if (polled.newNotifications.length > 0) {
        setNotifications(polled.newNotifications)
      } else if (enterpriseOne.client.callAISService !== undefined) {
        setNotifications(await listJdeNotifications(enterpriseOne.client).catch(() => []))
      }
    } catch (caught: unknown) {
      setAlertsError(caught instanceof Error ? caught.message : 'Unable to poll JDE alerts.')
    } finally {
      setAlertsBusy(false)
    }
  }

  return {
    alertsOpen,
    setAlertsOpen,
    alertsBusy,
    alertsError,
    watchlistAlerts,
    notifications,
    alertCount: watchlistAlerts.length + notifications.filter((n) => n.unread).length,
    refreshAlerts,
    clearAlerts: () => {
      setWatchlistAlerts([])
      setNotifications([])
    },
  }
}

function renderPlayerModalSheets(options: {
  readonly props: AndroidPlayerAppProps
  readonly ctrl: ReturnType<typeof useAndroidPlayerController>
  readonly printer: ReturnType<typeof useAndroidPrinterRuntime>
  readonly shift: ReturnType<typeof useShiftHandoffState>
  readonly alerts: ReturnType<typeof usePlayerAlertsState>
  readonly isOnline: boolean
  readonly printerModalOpen: boolean
  readonly diagnosticsOpen: boolean
  readonly cameraScanHandler: ((barcode: string) => void) | undefined
  readonly onClosePrinter: () => void
  readonly onCloseDiagnostics: () => void
  readonly onClearCameraScan: () => void
  readonly handleBiometricUnlock: () => Promise<BiometricAuthResult>
}): ReactNode {
  const { props, ctrl, printer, shift, alerts, isOnline } = options
  return (
    <>
      <AlertsDrawerSheet
        busy={alerts.alertsBusy}
        error={alerts.alertsError}
        notifications={alerts.notifications}
        onClearAlerts={alerts.clearAlerts}
        onClose={() => alerts.setAlertsOpen(false)}
        onRefresh={() => void alerts.refreshAlerts()}
        open={alerts.alertsOpen}
        watchlistAlerts={alerts.watchlistAlerts}
      />
      <FleetDiagnosticsModal
        collector={ctrl.telemetry}
        deviceId={ctrl.deviceId}
        environment={ctrl.enterpriseOne?.user.environment ?? ctrl.config.defaultEnvironment ?? ''}
        isOnline={isOnline}
        mdmSource={ctrl.config.source}
        onClose={options.onCloseDiagnostics}
        onExportBundle={props.onExportDiagnosticsBundle}
        open={options.diagnosticsOpen}
        printerSummary={formatPrinterSummary(printer.printerSettings)}
        scannerPreset={ctrl.scanner.kind}
      />
      <PrinterSetupModal
        nativeModule={props.nativePrinterModule}
        onClose={options.onClosePrinter}
        onSave={printer.savePrinter}
        open={options.printerModalOpen}
        printerDriver={printer.effectivePrinter}
        runtimeEnv={printer.runtimeEnv}
        settings={printer.printerSettings}
      />
      {ctrl.enterpriseOne !== undefined ? (
        <ShiftHandoffSheet
          busy={shift.shiftBusy}
          currentUserId={ctrl.enterpriseOne.user.userId}
          error={shift.shiftError}
          lockedByIdle={shift.lockedByIdle}
          onBiometricUnlock={() => void shift.unlockWithBiometrics(options.handleBiometricUnlock)}
          onClose={() => shift.setShiftOpen(false)}
          onSwitchOperator={(creds) => {
            void shift.submitSwitch(creds)
          }}
          open={shift.shiftOpen}
        />
      ) : null}
      <CameraScanModal
        onClose={options.onClearCameraScan}
        onScanned={(barcode) => {
          const cb = options.cameraScanHandler
          options.onClearCameraScan()
          cb?.(barcode)
        }}
        open={options.cameraScanHandler !== undefined}
        renderCamera={props.renderCamera}
      />
      {renderActiveReauthSheet({
        enterpriseOne: ctrl.enterpriseOne,
        storedSession: ctrl.storedSession,
        config: ctrl.config,
        reauthReason: ctrl.reauthReason,
        reauthBusy: ctrl.reauthBusy,
        reauthError: ctrl.reauthError,
        secureStore: props.secureStore,
        onOidcLaunchAuth: props.onOidcLaunchAuth,
        onReauthenticate: props.onReauthenticate,
        onSessionExpired: ctrl.handleSessionExpired,
        runInlineReauth: ctrl.runInlineReauth,
        onSignOut: ctrl.handleSignOut,
        onDismiss: () => ctrl.setReauthReason(undefined),
      })}
    </>
  )
}

function mapPhotoUploadStatus(
  outcome: 'confirmed' | 'rejected' | 'uncertain',
): 'success' | 'failure' | 'unknown' {
  if (outcome === 'confirmed') {
    return 'success'
  }
  return outcome === 'rejected' ? 'failure' : 'unknown'
}

function resolvePhotoOutboxSessionIdentity(
  e1: EnterpriseOne | undefined,
  env: StackRuntimeEnv,
):
  | { readonly userId: string; readonly environment: string; readonly targetIdentity: string }
  | undefined {
  if (e1 === undefined) {
    return undefined
  }
  const targetIdentity = e1.targetIdentity?.trim() || env.targetIdentity?.trim() || ''
  if (targetIdentity === '') {
    return undefined
  }
  return {
    userId: e1.user.userId,
    environment: e1.user.environment ?? '',
    targetIdentity,
  }
}

function useOfflinePhotoOutboxDrain(options: {
  readonly providedOutbox: OfflinePhotoOutbox | undefined
  readonly runtimeEnv: StackRuntimeEnv
  readonly enterpriseOne: EnterpriseOne | undefined
  readonly isOnline: boolean
  readonly demoMode: boolean
}): void {
  const photoOutbox = useMemo(
    () =>
      options.providedOutbox ?? createOfflinePhotoOutbox({ storage: options.runtimeEnv.storage }),
    [options.providedOutbox, options.runtimeEnv.storage],
  )
  useEffect(() => {
    const e1 = options.enterpriseOne
    const client = e1?.client
    const env = options.runtimeEnv
    const currentSessionIdentity = resolvePhotoOutboxSessionIdentity(e1, env)
    if (
      !options.isOnline ||
      options.demoMode ||
      client?.callAISService === undefined ||
      currentSessionIdentity === undefined
    ) {
      return
    }
    let active = true
    void photoOutbox
      .drain({
        isOnline: options.isOnline,
        currentSessionIdentity,
        isSessionLive: () => active,
        upload: async (entry, bytes) => {
          const intent = compileMediaObjectUploadIntent({
            moStructure: entry.moStructure,
            moKey: entry.moKey,
            fileName: entry.fileName,
            mimeType: entry.mimeType,
            bytes,
          })
          const unit = createPreparedDispatchUnit({
            specId: 'android-photo-outbox',
            scopeKey: effectScopeKey(
              'mutation-checkpoint',
              { stackId: 'android-photo-outbox' },
              entry.id,
            ),
            bindingKey: `photo-outbox:${entry.id}`,
            orchestration: `F00165:${entry.moStructure}`,
            label: `Upload ${entry.fileName}`,
            inputsSummary: `${entry.moStructure}(${entry.moKey.join('|')})`,
            resolvedInputs: { id: entry.id, sha256: entry.sha256, fileName: entry.fileName },
            mappedPayload: { moStructure: entry.moStructure, moKey: entry.moKey },
            intent,
            now: env.now(),
          })
          const dispatched = await dispatchPreparedMutation({
            unit,
            env,
            terminal: 'retain-confirmed',
            beforeSend: () => active,
            send: async (attempt) => {
              const executed = await executeIntent(attempt, {
                client,
                mediaUploadBytes: bytes,
                expectedKind: 'moUpload',
                effectMode: env.effectMode,
              })
              if (executed.kind !== 'moUpload') {
                throw new Error('Unexpected write intent kind for offline photo upload.')
              }
              return executed.result
            },
            classify: (res) => ({
              status: mapPhotoUploadStatus(res.outcome),
              message: res.message ?? `Uploaded ${entry.fileName}`,
            }),
          })
          const alreadyConfirmed =
            dispatched.outcome === 'blocked' &&
            typeof dispatched.error === 'object' &&
            dispatched.error !== null &&
            'existingStatus' in dispatched.error &&
            (dispatched.error as { readonly existingStatus?: unknown }).existingStatus ===
              'confirmed'
          const ok = dispatched.outcome === 'confirmed' || alreadyConfirmed
          return {
            ok,
            ...(!ok ? { error: dispatched.message } : {}),
          }
        },
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [options.demoMode, options.enterpriseOne, options.isOnline, options.runtimeEnv, photoOutbox])
}

function useAndroidRuntimeServices(
  props: AndroidPlayerAppProps,
  ctrl: ReturnType<typeof useAndroidPlayerController>,
) {
  const isOnline = useDeviceConnectivity({
    controlledOnline: props.isOnline,
    aisBaseUrl: ctrl.storedSession?.baseUrl ?? ctrl.config.aisBaseUrl,
    demoMode: ctrl.demoMode,
    nativeModule: props.nativeConnectivityModule,
    fetchFn: props.connectivityFetch,
  })
  const printer = useAndroidPrinterRuntime({
    providedRuntimeEnv: props.runtimeEnv,
    providedLabelPrinter: props.labelPrinter,
    nativePrinterModule: props.nativePrinterModule,
    secureStore: props.secureStore,
    allowUnqualifiedWrites: ctrl.config.allowUnqualifiedWrites,
    demoMode: ctrl.demoMode,
  })
  useOfflinePhotoOutboxDrain({
    providedOutbox: props.photoOutbox,
    runtimeEnv: printer.runtimeEnv,
    enterpriseOne: ctrl.enterpriseOne,
    isOnline,
    demoMode: ctrl.demoMode,
  })
  return { isOnline, printer }
}

/** Mode A Android Handheld Player for JD Edwards EnterpriseOne Stacks (Zebra & Honeywell). */
export function AndroidPlayerApp(props: AndroidPlayerAppProps) {
  const ctrl = useAndroidPlayerController(props)
  const { isOnline, printer } = useAndroidRuntimeServices(props, ctrl)
  const [activityTick, setActivityTick] = useState(0)
  const [themeMode, setThemeMode] = useState<NativeThemeMode>('light')
  const recordOperatorActivity = useCallback(() => setActivityTick((n) => n + 1), [])
  const shift = useShiftHandoffState({
    enterpriseOne: ctrl.enterpriseOne,
    idleLockMs: props.idleLockMs,
    activityTick,
    config: ctrl.config,
    storedSession: ctrl.storedSession,
    secureStore: props.secureStore,
    onSwitchOperator: props.onSwitchOperator,
    onSessionExpired: ctrl.handleSessionExpired,
    runInlineReauth: ctrl.runInlineReauth,
  })
  const alerts = usePlayerAlertsState(ctrl.enterpriseOne, ctrl.stacks)
  const [printerModalOpen, setPrinterModalOpen] = useState(false)
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const [cameraScanHandler, setCameraScanHandler] = useState<
    ((barcode: string) => void) | undefined
  >(undefined)
  const photoDriver = useMemo(
    () => props.photoDriver ?? createExpoPhotoCaptureDriver(),
    [props.photoDriver],
  )
  const signInHandlers = buildPlayerSignInHandlers({
    config: ctrl.config,
    secureStore: props.secureStore,
    onOidcLaunchAuth: props.onOidcLaunchAuth,
    onSessionExpired: ctrl.handleSessionExpired,
    runAuthFlow: ctrl.runAuthFlow,
  })
  const handleCaptureLocation = props.onCaptureLocation ?? (() => captureExpoLocation())
  const handleImportSpreadsheet = props.onImportSpreadsheet ?? (() => pickExpoSpreadsheet())
  const handleSharePdf =
    props.onSharePdf ??
    ((fileName: string, dataUri: string) => {
      void shareExpoPdfDataUri(fileName, dataUri)
    })
  const handleBiometricUnlock = props.onBiometricUnlock ?? (() => authenticateExpoBiometric())

  return (
    <NativeThemeProvider feedback={ctrl.feedback} mode={themeMode}>
      <View
        onTouchStart={recordOperatorActivity}
        style={styles.appRoot}
        testID="android-player-root"
      >
        {renderPlayerScreen({
          booting: ctrl.booting,
          authBusy: ctrl.authBusy,
          authError: ctrl.authError,
          config: ctrl.config,
          enterpriseOne: ctrl.enterpriseOne,
          activeStack: ctrl.activeStack,
          operatingContext: ctrl.operatingContext,
          onSwitchBranchPlant: ctrl.switchBranchPlant,
          stacks: ctrl.stacks,
          skippedCount: ctrl.skippedCount,
          catalogWarning: ctrl.catalogWarning,
          catalogTrustError: ctrl.catalogTrustError,
          catalogLoading: ctrl.catalogLoading,
          runtimeEnv: printer.runtimeEnv,
          scanner: ctrl.scanner,
          photoDriver,
          isOnline,
          printerSummary: formatPrinterSummary(printer.printerSettings),
          alertCount: alerts.alertCount,
          themeMode,
          demoMode: ctrl.demoMode,
          allowUnqualifiedWrites: ctrl.config.allowUnqualifiedWrites,
          onCycleTheme: () => {
            recordOperatorActivity()
            setThemeMode((prev) => nextThemeMode(prev))
          },
          onOperatorActivity: recordOperatorActivity,
          onOpenAlerts: () => {
            recordOperatorActivity()
            alerts.setAlertsOpen(true)
            void alerts.refreshAlerts()
          },
          onOpenDiagnostics: () => {
            recordOperatorActivity()
            setDiagnosticsOpen(true)
          },
          onOpenPrinterSetup: () => {
            recordOperatorActivity()
            setPrinterModalOpen(true)
          },
          onOpenShiftHandoff: () => {
            recordOperatorActivity()
            shift.setShiftOpen(true)
          },
          onRequestCameraScan: (onScanned) => {
            recordOperatorActivity()
            setCameraScanHandler(() => onScanned)
          },
          onCaptureLocation: handleCaptureLocation,
          onImportSpreadsheet: handleImportSpreadsheet,
          onSharePdf: handleSharePdf,
          ...signInHandlers,
          onLaunchDemo: ctrl.handleLaunchDemo,
          onSelectStack: (spec) => {
            recordOperatorActivity()
            ctrl.setActiveStack(spec)
          },
          onCloseStack: () => {
            recordOperatorActivity()
            ctrl.setActiveStack(undefined)
          },
          onRefreshCatalog: () => {
            recordOperatorActivity()
            if (ctrl.enterpriseOne !== undefined) {
              void ctrl.refreshCatalog(ctrl.enterpriseOne)
            }
          },
          onSignOut: ctrl.handleSignOut,
        })}
        {renderPlayerModalSheets({
          props,
          ctrl,
          printer,
          shift,
          alerts,
          isOnline,
          printerModalOpen,
          diagnosticsOpen,
          cameraScanHandler,
          onClosePrinter: () => setPrinterModalOpen(false),
          onCloseDiagnostics: () => setDiagnosticsOpen(false),
          onClearCameraScan: () => setCameraScanHandler(undefined),
          handleBiometricUnlock,
        })}
      </View>
    </NativeThemeProvider>
  )
}

const styles = StyleSheet.create({
  appRoot: {
    flex: 1,
  },
  stackScreen: {
    flex: 1,
  },
  headerActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: m.space1,
  },
  listGap: {
    gap: m.space3,
  },
})
