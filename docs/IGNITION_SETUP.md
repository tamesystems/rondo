# Ignition 8.3 Perspective Setup & Module Signing Guide

Guide for building, signing, installing, and configuring `E1Stacks-<version>.modl` on **Inductive Automation Ignition 8.3+**.

## 1. Building the Module (`.modl`)

Prerequisites:
- Node.js ≥ 24 & `pnpm`
- JDK 17+ (build targets Java 17 bytecode via `--release 17`)
- Gradle 8.x / 9.x

```sh
# Builds packages/rondo-ignition-web/dist/e1-stacks-perspective.umd.js, runs JUnit 5 safety tests,
# and packages packages/rondo-ignition-module/build/E1Stacks-0.1.0.unsigned.modl
pnpm run ignition:build

# Run Java JUnit 5 tests only (SQLite WAL+FULL checkpoints, AIS 444/5xx proxy, CSRF, tag allowlist)
pnpm run ignition:test
```

## 2. Signing for Production Gateways (`PKCS#12` / CI Keystore)

By default, local builds skip signing and emit `E1Stacks-<version>.unsigned.modl` (which can be loaded on non-production Gateways started with `-Dignition.allowunsignedmodules=true` in `ignition.conf`).

For production Gateways, configure `io.ia.sdk.modl` signing properties via Gradle properties (`~/.gradle/gradle.properties` or `-P...`) or CI secrets:

```properties
ignition.signing.keystoreFile=/path/to/e1stacks-signing.p12
ignition.signing.keystorePassword=${env.IGNITION_SIGNING_KEYSTORE_PASSWORD}
ignition.signing.certFile=/path/to/e1stacks-signing-chain.pem
ignition.signing.certAlias=e1stacks
ignition.signing.certPassword=${env.IGNITION_SIGNING_CERT_PASSWORD}
```

Then run `pnpm run ignition:build` to produce the signed `E1Stacks-<version>.modl`.

## 3. Air-Gapped Gateway Installation

1. Copy `E1Stacks-<version>.modl` to the Ignition 8.3 Gateway host.
2. Open **Gateway Web UI → Config → System → Modules → Install or Upgrade a Module**.
3. Upload the `.modl`, accept the certificate & free-module license, and verify **E1 Stacks Perspective** enters `Running` state.
4. Open Ignition Designer → Perspective → **JD Edwards** palette group → drag **E1 Stack Player** onto any View.

## 4. Configuring JDE AIS Connection Profiles (`profiles.json`)

Create `{IGNITION_DATA}/config/modules/com.e1pages.ignition.stacks/profiles.json` on the Gateway:

```json
{
  "profiles": [
    {
      "profileId": "default",
      "baseUrl": "https://ais-prod.company.internal:9201",
      "authMode": "oidc",
      "secretProvider": "",
      "secretName": "",
      "timeoutMs": 30000,
      "maxResponseBytes": 10485760,
      "allowInsecureHttp": false,
      "allowedOrchPrefix": "ORCH_MES_",
      "catalogOrchName": "ORCH_MES_STACK_CATALOG",
      "readOnlyOrchestrations": ["ORCH_MES_WO_LOOKUP"]
    },
    {
      "profileId": "kiosk-dv",
      "baseUrl": "https://ais-dv.company.internal:9201",
      "authMode": "token",
      "timeoutMs": 30000,
      "maxResponseBytes": 10485760,
      "allowInsecureHttp": false,
      "allowedOrchPrefix": "ORCH_"
    }
  ]
}
```

### Auth Modes
- **`oidc` (Recommended):** Forwards the authenticated Perspective session's OIDC Bearer token to JDE AIS (Tools 9.2.26+). True per-operator JDE UDO authorization & audit trail.
- **`token` (Shared Kiosk HMI):** Exchanges operator credentials via `POST /data/e1-stacks/ais/reauth` → `/jderest/v2/tokenrequest` and stores the AIS token strictly in Gateway RAM (`AisSessionVault`). On HTTP `444` expiry, the browser displays an inline re-auth modal without unmounting `StackSession`.
- **`serviceAccount`:** Resolves credentials via Ignition 8.3 `SecretProvider` (`secretProvider` + `secretName`) so zero plaintext passwords exist in JSON or project exports.

### Read-Only Orchestration Allowlist (`readOnlyOrchestrations`)
- **`readOnlyOrchestrations` (optional string array, defaults to `[]`):** Lists orchestration names that the Gateway permits to run as read-only (`mode: "read"`) without PLC tag quality gates or durable lease fencing.
- **Fail-closed default:** When `readOnlyOrchestrations` is omitted or empty, every orchestration requires PLC tag quality verification and an active server lease fence even if the caller passes `mode: "read"`. Every listed orchestration must also be permitted by `allowedOrchPrefix` (or `catalogOrchName`).

### Gateway Trust Pins (`trust.json`)

Create `{IGNITION_DATA}/config/modules/com.e1pages.ignition.stacks/trust.json` on the Gateway to pin the Ed25519 public keys that verify signed Mode A Stacks:

```json
{
  "version": 1,
  "publicKeys": { "pd-key-2026": "<64-character lowercase hex Ed25519 public key>" },
  "allowedEnvironments": ["JPD920"]
}
```

`IgnitionStackHost` fetches these pins from authenticated `GET /data/e1-stacks/trust` and passes them into the host controller. Page/view scripts and Perspective props cannot override them. If the file exists but is malformed, the host fails closed with an operator-facing error.

### Gateway Storage & Routes
- Durable checkpoints & per-station mutex leases: `{IGNITION_DATA}/e1-stacks/checkpoints.db` (SQLite `WAL` + `synchronous = FULL`).
- Mounted browser player bundle: `/res/e1-stacks/e1-stacks-perspective.umd.js`
- Authenticated DataRoutes (`X-CSRF-Token` required on all mutations):
  - `POST /data/e1-stacks/ais/invoke`
  - `POST /data/e1-stacks/ais/reauth`
  - `GET | PUT | DELETE /data/e1-stacks/checkpoints/{station}/{key}`
  - `POST | DELETE /data/e1-stacks/locks/{station}/{name}`
  - `GET /data/e1-stacks/health?profile={id}`
  - `GET /data/e1-stacks/trust`
