# Android Handheld Build, Hardware & Device Smoke Guide

This guide covers building, configuring, and verifying `@tamesystems/rondo-player-android` (Mode A Handheld Player) and standalone Mode B / Level 5 Android apps (`pnpm stack:bake --target=android` / `pnpm stack:eject --target=android`) for **Zebra** (TC58, TC78, MC3300, WT6300) and **Honeywell** (CT47, CK65, EDA52) rugged handhelds.

---

## 1. Prerequisites (Local Gradle Build or EAS Build)

- **Node.js 22+** & **pnpm 10+**
- **JDK 17** (`java -version`)
- **Android SDK** (`ANDROID_HOME` set, Android SDK Platform 35+ & Build-Tools installed) — or use **Expo EAS Build** (`eas build --platform android --profile preview`) for cloud APK/AAB signing without a local Android SDK.

---

## 2. Generate & Verify the Native Android Project (`expo prebuild`)

From the repository root:

```sh
pnpm --filter @tamesystems/rondo-player-android prebuild -- --platform android --clean
```

Verify the generated artifacts under `apps/player-android/android/`:

1. **`app/src/main/AndroidManifest.xml`**:
   - `android:usesCleartextTraffic="false"` (HTTPS-only AIS transport enforced; `EAS_BUILD_PROFILE=production` rejects `E1_ALLOW_CLEARTEXT=true`).
   - `android:fullBackupContent="@xml/e1_player_backup_rules"` and `android:dataExtractionRules="@xml/e1_player_data_extraction_rules"` (SQLite WAL ledgers and SecureStore tokens excluded from cloud backup).
   - `<meta-data android:name="android.content.APP_RESTRICTIONS" android:resource="@xml/e1_app_restrictions"/>` (Android Enterprise Managed Configurations).
   - `android.permission.CAMERA` present; `android.permission.RECORD_AUDIO` removed (`tools:node="remove"`).
2. **Native Kotlin Hardware & MDM Modules** (`app/src/main/java/org/e1pages/player/hardware/`):
   - `E1HardwareScannerModule.kt` — Android 13+ `Context.RECEIVER_EXPORTED` `BroadcastReceiver` for Zebra DataWedge (`com.symbol.datawedge.api.RESULT_ACTION`) and Honeywell Scan-to-Intent (`com.honeywell.decode.intent.action.SCAN`), plus `provisionDataWedgeProfile(...)`.
   - `E1ManagedConfigModule.kt` — reads `RestrictionsManager.applicationRestrictions` for Intune / SOTI MobiControl / Workspace ONE.
   - `E1HardwarePackage.kt` — registered automatically in `MainApplication.kt`.
3. **Monorepo Gradle Bundle Inputs** (`app/build.gradle`):
   - `BundleHermesCTask` tracks workspace `packages/*/src/**` so Hermes release bundles stay in sync with monorepo packages.

---

## 3. Compile Debug / Release APK

### Local Gradle Debug APK (requires `ANDROID_HOME`)

```sh
cd apps/player-android/android
./gradlew assembleDebug
# Output: apps/player-android/android/app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

### Cloud Signed APK / Play Store AAB via EAS Build

```sh
cd apps/player-android
eas build --platform android --profile preview      # Internal sideload / MDM APK
eas build --platform android --profile production   # Signed AAB (HTTPS-only enforced)
```

---

## 4. Enterprise MDM (`AppConfig`) Keys

Upload the generated APK to **Microsoft Intune**, **SOTI MobiControl**, or **Omnissa Workspace ONE**. The MDM console reads `res/xml/e1_app_restrictions.xml` automatically and exposes:

| Key | Type | Purpose |
| --- | --- | --- |
| `aisBaseUrl` | string | Canonical HTTPS JDE AIS URL (`https://ais.company.com`) |
| `lockServerUrl` | boolean | Locks the AIS Server URL field on Sign In (`true` recommended for plant floor) |
| `scannerPreset` | choice | `keyboard-wedge`, `zebra-datawedge`, `honeywell-intent`, or `camera` |
| `defaultEnvironment` | string | Default JDE environment (`JPD920`, `JPY920`) |
| `defaultRole` | string | Default JDE role (`*ALL`) |
| `oidcIssuer` | string | HTTPS OIDC issuer URL (enables one-tap **Sign In with SSO**) |
| `oidcClientId` | string | Public PKCE OAuth 2.0 client ID |
| `oidcScope` | string | Optional scopes (default: `openid profile offline_access`) |
| `catalogListOrchestration` | string | Optional Mode A catalog list orchestration override |
| `catalogGetSpecOrchestration` | string | Optional Mode A catalog spec retrieval orchestration override |

---

## 5. Emulator & Zebra/Honeywell Device Smoke Checklist

1. **Automated Maestro Flow** (Android Emulator or USB-attached device):
   ```sh
   maestro test apps/player-android/.maestro/smoke-transfer.yaml
   ```
2. **Zebra DataWedge Intent Smoke**:
   - Set `scannerPreset` to `zebra-datawedge` (or verify auto-provisioned `E1PlayerHandheld` profile in DataWedge).
   - Pull hardware trigger while no text input is focused → verify barcode routes cleanly into the active `scan` field with audible/haptic feedback.
3. **Honeywell Scan-to-Intent Smoke**:
   - In Honeywell Settings → Scanning → Internal Scanner → Data Processing Settings → enable **Intent Output** with action `com.honeywell.decode.intent.action.SCAN`.
   - Pull hardware trigger → verify barcode routes into the active `scan` field.
4. **Wi-Fi Drop Reconciliation Smoke**:
   - Toggle Airplane Mode immediately after tapping a mutation button → verify `GuardedReconcileNotice` locks further writes → reconnect Wi-Fi → tap **Check JDE** → verify live evidence → confirm attestation to unlock.
5. **Mid-Shift HTTP `444` Recovery Smoke**:
   - Expire AIS session token server-side while half-way through a warehouse form → trigger an action → verify `InlineReauthSheet` appears over the active screen → sign in again → verify all entered/scanned form state is preserved intact.
6. **`F00165` Photo Compression Smoke**:
   - Tap **Take Photo** on an attachment block → verify resized JPEG (`<= 1600px`, `<= 1.5 MB`) uploads cleanly to JD Edwards Media Objects.
