# JD Edwards EnterpriseOne Customer Setup Kit

This kit provides CNC administrators and Orchestrator Studio developers with everything required to install **E1 Stacks Studio**, **Mode A E1 Classic Page Player**, and **Mode A Android Handheld Player** on any **JD Edwards EnterpriseOne Tools 9.2.26+** environment — with zero external middleware servers.

---

## Architecture Overview

1. **Zero-Orchestration Prototyping (Day 1 — Zero CNC Changes Needed)**
   - Works out-of-the-box with standard AIS `/jderest/v2/dataservice`, `/jargonservice`, `/file/list`, and `/file/gettext`.
   - Author read-only DataBrowse inquiries, `F0005` UDC dropdowns, and `F00165` Media Object note panels immediately using **Standalone Studio Direct AIS Connect** (`apps/studio`).
2. **Mode A Managed Catalog (Single-Deploy E1 Classic Page + Android Player)**
   - Uses one small custom table (`F55STACKS`), one Media Object Data Structure (`GT55STACKS`), and 4 Orchestrator Studio objects (`E1STACKS_ORCH_*`) so Business Analysts publish and version apps directly into EnterpriseOne without re-uploading `.zip` or `.apk` packages.
   - See [F55STACKS_TABLE_SPEC.md](./F55STACKS_TABLE_SPEC.md) and [CATALOG_ORCHESTRATIONS.md](./CATALOG_ORCHESTRATIONS.md).
3. **Starter Warehouse Handheld Orchestrations**
   - Contracts for the 4 built-in rugged Android templates (Inventory Transfer, PO Receiving, Cycle Count, Item/Location Inquiry).
   - See [WAREHOUSE_ORCHESTRATIONS.md](./WAREHOUSE_ORCHESTRATIONS.md).
4. **Lighthouse BA Workflows (WF 1–8) & Ignition 8.3 HMI Orchestrations**
   - Full input/output/form/table/security contracts and validated Orchestrator Studio importable UDO JSON definitions for all 8 Lighthouse BA workbenches and Ignition shop-floor HMI templates.
   - See [LIGHTHOUSE_AND_IGNITION_ORCHESTRATIONS.md](./LIGHTHOUSE_AND_IGNITION_ORCHESTRATIONS.md).

---

## Step-by-Step CNC Installation Checklist

1. **Verify AIS Prerequisites**
   - EnterpriseOne Tools **9.2.26+** with AIS Server reachable over **HTTPS (TLS 1.2+)**.
   - Confirm `/jderest/v2/capabilities` and `/jderest/v2/discover` respond for an authorized developer role.
   - If running **Standalone Studio** outside JAS, add the Studio origin to AIS `cors.allowed.origins` in Server Manager (`jas.ini` / `rest.ini`).
2. **Create Mode A Catalog Objects in DV (OMW Project `E1STACKS_BASE`)**
   - Create `F55STACKS`, `V55STACKS`, and `GT55STACKS` per [F55STACKS_TABLE_SPEC.md](./F55STACKS_TABLE_SPEC.md).
   - Generate the table in DV/PY/PD (`GH9011` / OMW Table Operations).
   - Build or import the 4 catalog orchestrations per [CATALOG_ORCHESTRATIONS.md](./CATALOG_ORCHESTRATIONS.md) and grant UDO View/Run security (`P00950` / `P98220U`) to operator roles.
3. **Upload E1 Classic Pages (Optional Web Targets)**
   - Run `pnpm run package` (or build pinned Players first; see Ed25519 pin deployment below) and upload the generated Classic Page `.zip` via **EnterpriseOne Page Composer → Manage Content → Classic Pages → Upload HTML Content**.
4. **Verify via In-Studio Health Check**
   - Open E1 Stacks Studio, connect to AIS, and click **Health** in the top toolbar to run all 5 read-only probes (`capabilities`, `discover`, `catalog`, `databrowse`, `mediaObjects`).

---

## DV → PY → PD Promotion & Cryptographic Signing Governance

1. **Semantic Diff & OMW Manifest**: Before promoting a Stack from `JDV920` → `JPY920` → `JPD920`, open **Publish to E1 Player** to inspect the automated semantic diff (highlighting any new/changed mutations) and download the CNC runbook.
2. **Versioned Releases & Rollback**: Publish with semantic versions (`1.0.0`, `1.1.0`, `1.1.1`). Keep prior `GT55STACKS` Media Object keys archived (`<STACK_ID>_v<VERSION>`) so `E1STACKS_ORCH_ROLLBACK` can switch the active pointer back immediately without rebuilding an APK or Classic Page zip.
3. **Ed25519 Spec Signing (`e1-signed-stack-v2`) and Deployment Pins**:
   - Generate an Ed25519 key pair in Studio's Promotion wizard (**Generate signing key pair**) or with `generateEd25519SigningKeyPair()`. Store the 64-character hex private key outside the browser and in trusted publishing/CI tooling only. Studio keeps the private key in component memory only, never saves it, and clears it after publishing.
   - Publish with `publishJdeStackSpec(..., { signing: { privateKeyHex, keyId }, environment: 'JPD920' })`. The matching public key and `keyId` are public and belong in the shipped Player artifact or Gateway configuration.
   - **Signature policy (fail-closed):** Production environments (`PD*`, `JPD*`, `PROD`, `PRODUCTION`), empty environments, and unknown environment names always require a valid pinned Ed25519 signature. Only explicitly named DV/PY environments (`JDV*`, `JPY*`, `DV*`, `PY*`) may leave `requireSignature` unset to allow unsigned specs. Unknown key IDs, tampered payloads, missing pins, and unsigned specs are refused.
   - **Classic Page pins (travel with the shipped zip, never JDE data):**
     1. In Studio, after generating the signing key pair, open **Export / Deploy → Classic Page**. The **Trusted Signing Key ID** and **Trusted Ed25519 Public Key** fields prefill with the generated public key (never the private key). Confirm the **Allowed JDE Environments** (for example `JPD920`) and download the Classic Page `.zip`.
     2. From the CLI, package a built Player with pinned keys and environments:
        `node scripts/package-classic-page.ts player --verify-digest --trust-key=pd-key-2026=<64-char-hex-public-key> --trust-env=JPD920`
        or pass a JSON manifest (shape below) with `--trust-manifest=<path>` or `RONDO_TRUST_MANIFEST=<path>`.
     3. The packaging step writes `trust-manifest.js` into the Classic Page artifact, injects it into `home.html` before the Player module boots, and refreshes the immutable `dist/` digest receipt so edits to the manifest fail `verifyDistDigest`. The Player reads the pinned manifest at boot. A JDE data administrator cannot swap the keys because the keys are not read from `F00165` or any JDE table/media object.
     4. With no manifest embedded, PD Players refuse every Stack (unsigned, unverified v2, and signed v2 without pins).
   - **Ignition 8.3 Gateway pins:** create `{IGNITION_DATA}/config/modules/com.e1pages.ignition.stacks/trust.json` with the manifest below. The Gateway exposes it at authenticated `GET /data/e1-stacks/trust`; `IgnitionStackHost` fetches it through the runtime-env path and treats it as authoritative over any Perspective/page props. A page script cannot override Gateway pins.
   - **Android packaging:** Android project exports embed the same `trust-manifest.js` and `src/trust.ts` from the shared trust pin fields. Validate the manifest before building an APK. The catalog Android Player embeds the same manifest JSON via `E1_TRUST_MANIFEST=<path-or-json>` (or `RONDO_TRUST_MANIFEST`) into Expo `extra.trustManifest` at build time, or accepts it as the `trustManifest` Android Enterprise managed-configuration string; a missing manifest refuses production catalog stacks and a malformed manifest fails closed at boot.
   - **Trust manifest shape and validation:**
     ```json
     {
       "version": 1,
       "publicKeys": { "pd-key-2026": "<64-character lowercase hex Ed25519 public key>" },
       "allowedEnvironments": ["JPD920"]
     }
     ```
     Malformed manifests (bad hex, wrong key length, empty key map, duplicate key IDs, missing allowed environments) fail closed at boot with an operator-facing error and refuse all Stacks. Keep at most one signing key active per key ID and rotate by adding the new public key alongside the old one before switching publishers.
