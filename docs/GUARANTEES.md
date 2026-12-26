# Rondo System Guarantees

Accepted by the owner on 2026-12-15 after independent drafts and cross-review by Claude Fable 5.2 and Codex GPT-6.2 Sol. These are the promises Rondo makes. Every test, harness and release gate exists to produce evidence for one of them (see [`E2E_ARCHITECTURE.md`](E2E_ARCHITECTURE.md) and R8/R9 in [`VERIFIABILITY_PLAN.md`](VERIFIABILITY_PLAN.md)).

## 1. Summary

> **Current Status (2026-12-26 — Waves GC-1 through GC-8 Closed):** All code-level M1–M11 guarantee violations originally recorded below from the Dec 15 `5e7367f` baseline have been fixed and gated in automated CI (`docs/GUARANTEE_AND_POSITIONING_CLOSURE_PLAN.md`, `31/31` items complete). The machine-checked evidence ledger [`docs/verifiability/guarantee-evidence.json`](./verifiability/guarantee-evidence.json) is ratcheted down from `18` open gaps to **`3` hardware/environment-gated gaps** (live Tools `9.2.7.2` + least-privilege BA captures, physical TC52/CT45 battery-pull qualification, and external live `rondo-qa` AIS/JAS contract lane). The original Dec 15 baseline text below is preserved for historical audit provenance.

Rondo should make eleven promises, M1–M11, covering what it does to JD Edwards (JDE), what it shows people, how its editors behave, what a published stack can be trusted to do, and what we ship. M10 and M11 were added later (see below). Today eight are violated and one (M8, secrets) is partly held. Section 6 is the fix backlog (R9); section 7 records the owner decisions.

*Basis: source review of `main` at `5e7367f` by Claude and Codex; no tests were run. "Violated" means a code path breaks the promise.*

## 2. The common rule

**Rondo refuses a protected action when its guarantee cannot be met, and explains why.** An administrator may select an explicitly supported weaker mode. Affected screens identify the weaker protection.

An **effect** is any change outside Rondo: JDE writes, catalog publish and rollback, PLC tag writes, and label prints.

All promises assume a trusted host, reported identity, secure storage and signing authority, and that JDE enforces its own permissions.

## 3. The guarantees

### M1. Outcomes are truthful

**Promise.** Rondo reports an effect as done only when the system that performed it confirmed it, and as failed only when it certainly did not happen. Partial and unconfirmed outcomes are shown as such.

- **Not promised / assumes:** that the confirmation itself is correct. For labels, confirmed means the printer acknowledged the job. Transport-only handoff is shown as sent, with acceptance unconfirmed. Physical output is outside the promise.
- **Counter-example:** the Ignition Gateway refuses a tag write, and the activity log says "Wrote 1 to…".
- **Today: violated.** Ignition records success without reading the Gateway's result ([E1StackPlayerBridge.ts:171](../packages/rondo-ignition-web/src/E1StackPlayerBridge.ts#L171)). Android can report "Printed" once the data leaves the device ([stack-session.ts:5106](../packages/rondo-stacks/src/stack-session.ts#L5106)).

### M2. No blind repeats, no lost work

**Promise.** Within a supported journal domain (the storage that records sent work), each effect an operator confirms is dispatched at most once. Across crash, reload, reauthentication and reconnect, Rondo shows unsent and uncertain work with recovery instructions. Unknown outcomes block repeats and conflicting actions until authorized reconciliation establishes the result. Only known-unsent work resumes automatically. Retrying a dispatched effect requires verified absence and fresh confirmation.

- **Not promised / assumes:** exactly-once; spotting duplicates entered on two devices; surviving cleared browser data or a destroyed device; undoing a partial JDE commit. Assumes durable storage and locking.
- **Counter-example:** JDE accepts a publish, the reply is lost, and reopening Studio allows a repeat.
- **Today: violated.** The main write path claims before sending. Studio catalog writes use memory only ([jde-catalog.ts:433](../packages/rondo-stacks/src/jde-catalog.ts#L433)), tag writes are not recorded, and Android hard-codes weaker storage ([sqlite-runtime-env.ts:245](../apps/player-android/src/storage/sqlite-runtime-env.ts#L245)).

### M3. Effects land where the screen says

**Promise.** Rondo binds each effect to the confirmed destination, execution identity and stack revision. Confirmation shows the relevant server, environment, user, role, branch or plant, and any printer or tag destination. A mismatch at dispatch blocks the effect.

- **Not promised / assumes:** recall of a sent request; that JDE data is unchanged since it was read, unless the stack declares a freshness check.
- **Counter-example:** the author selects JPD920, Studio writes to the connected JDV920, and the banner says "Promoted to JPD920".
- **Today: violated.** Quick Publish treats the chosen environment as a label ([PublishPlayerModal.tsx:237](../apps/studio/app/stacks/PublishPlayerModal.tsx#L237)). The promotion wizard falls back to the current session ([PromotionWizardModal.tsx:152](../apps/studio/app/stacks/PromotionWizardModal.tsx#L152)).

### M4. Displayed data is honest

**Promise.** Rondo preserves the meaning of JDE values, identifies failed, incomplete, cached and sample data, and discards stale-context replies. Unreadable required inputs produce an error. Defaults apply only where explicitly configured or defined for an unbound input.

- **Not promised / assumes:** that data stays current, that the author bound the right field, or that Rondo detects truncation JDE does not mark.
- **Counter-example:** JDE returns 100 of 240 orders, and a planner takes 100 as the total.
- **Today: violated.** Cached data is labelled. Failed attachment loads are not ([stack-session.ts:1900](../packages/rondo-stacks/src/stack-session.ts#L1900)), and an unreadable row quantity can become 1 ([stack-session.ts:5791](../packages/rondo-stacks/src/stack-session.ts#L5791)).

### M5. Only Run and explicit live commands cause effects

**Promise.** Designing, previewing, simulating or opening a stack causes no effect. Commands that do, such as publish or live test, are labelled live. Simulated results are labelled simulated.

- **Not promised / assumes:** that an orchestration the author declared as a query is read-only inside JDE.
- **Counter-example:** pressing Submit in the preview marked "writes blocked" creates a sales order.
- **Today: violated by source trace; verify through the shipped preview.** Docked preview intercepts named mutation orchestrations and returns synthetic success ([VisualStudio.tsx:564](../apps/studio/app/stacks/studio/VisualStudio.tsx#L564)). Form Service, Media Object and report writes are forwarded to JDE ([durable-write-capability.ts:547](../packages/rondo-stacks/src/durable-write-capability.ts#L547)).

### M6. Production runs only approved stacks

**Promise.** Production catalog execution requires pinned Ed25519 verification (signatures checked against keys installed with the player) for the authenticated environment and catalog entry, plus required entitlement checks, before stack-driven calls. Missing or unknown environments use production policy. Demonstrations run offline.

- **Not promised / assumes:** that an approved stack is correct; protection from a stolen signing key or hostile JDE administrator; signatures on baked packages, which rely on the customer's package promotion.
- **Counter-example:** a new player opens an unsigned stack in JPD920 and runs its startup query.
- **Today: violated.** Classic and Android ship without pins ([main.tsx:24](../apps/player/app/main.tsx#L24)), so unsigned stacks can pass ([host-controller.ts:149](../packages/rondo-stacks/src/host-controller.ts#L149)). The unmerged `t3/ed25519-signing` branch binds the environment and requires pins for recognized production names. Pin provisioning, unknown environments, entry identity and live demo fallback remain open.

### M7. A published stack opens, unchanged, and can be restored

**Promise.** Success means a fresh supported Player can open the reviewed canonical revision under target trust rules. Published revisions are immutable. Rollback restores the selected eligible revision or reports a conflict. Publish and rollback reject a live revision changed since review.

- **Not promised / assumes:** byte identity; reversal of business transactions. Assumes the target catalog supports conditional updates and players hold the right pins.
- **Counter-example:** Studio reports a production promotion complete, and a correctly configured player rejects it.
- **Today: violated.** Wizard signatures use HMAC, which production refuses ([spec-signing.ts:376](../packages/rondo-stacks/src/spec-signing.ts#L376)). Quick Publish reuses the setup kit's version key ([jde-catalog.ts:593](../packages/rondo-stacks/src/jde-catalog.ts#L593)). Neither publish nor rollback reads the result back.

### M8. Secrets stay where they belong

**Promise.** Secrets stay out of distributed builds, stacks, logs and diagnostic exports. Rondo does not persist passwords, stores retained tokens only in platform secure storage, and handles private keys through explicit signing and provisioning.

- **Not promised / assumes:** protection on a compromised device or JDE web page; control of server-side logs.
- **Counter-example:** a JDE error echoes a token into a downloadable diagnostic.
- **Today: partial.** Android uses secure storage ([secure-session.ts:179](../apps/player-android/src/auth/secure-session.ts#L179)) and Studio builds are scanned for a planted secret. Redaction across logs and exports is unproven.

### M9. What you install is what was tested

**Promise.** Each release lists supported artifact, host, Tools and capability combinations and links each delivered artifact digest (fingerprint) to passing M1–M8 evidence. Failed or missing evidence is visible and blocks qualification. Missing capabilities block affected effects.

- **Not promised / assumes:** identical appearance across hosts; anything off the list; customers' custom orchestrations.
- **Counter-example:** the debug APK passes, and the separately built production app crashes on launch.
- **Today: violated.** The emulator tests a debug APK and does not gate the signed build ([native-release.yml:81](../.github/workflows/native-release.yml#L81)). The JDE drift check passes with nothing to check ([check-jde-drift.ts:126](../scripts/check-jde-drift.ts#L126)).

### M10. Editing does exactly what the screen showed

*Added by the owner on 2026-12-15.*

**Promise.** In every Rondo editor (Stacks Studio, the Orchestrator flow canvas, the form recorder and the Logic Extension editor), a direct-manipulation edit commits exactly the state the editor showed it would produce, as at most one edit, and nothing else. Drag and drop follows [Declarative Dragging](https://declarative-dragging.github.io) (Horowitz, Blinn and Heer, UIST 2026): the editor declares the candidate future states of the document, never drop-zone geometry, shows the candidate it will commit, and commits that candidate.

- **Not promised / assumes:** that the author chose the right state; animation smoothness or drag latency (performance is not a system guarantee, see section 7); layout of changes made by others on the server.
- **Counter-example:** dragging a step into a Rule's False branch saves it with an invented ID and respelled mappings; or a drop made after Ctrl+Z brings the undone Rule back.
- **Today: violated.** Cross-branch moves re-encode the moved step; a drop commits the document captured at drag start without a revision check ([OrchestratorStudio.tsx:1966](../packages/rondo-orchestrator/src/OrchestratorStudio.tsx#L1966)); a save reply applies concurrent edits twice; drop targets are offset at 85% and 115% zoom; every finished drag leaks its Escape handler ([declarative-drag.ts:367](../packages/rondo-ui/src/declarative-drag.ts#L367)); one click selects twice ([FlowCanvas.tsx:972](../packages/rondo-orchestrator/src/FlowCanvas.tsx#L972)); the form recorder commits the session captured at drag start ([FormRecorderPanel.tsx:336](../packages/rondo-orchestrator/src/FormRecorderPanel.tsx#L336)).

**Editing rules.** Each rule is a mechanical guard (R10 style).

- **E1. Preview is the commit.** The committed document content deep-equals the candidate last shown at release, or the one named by the menu item or key. Release never chooses again. Animation and floating are presentation only.
- **E2. Declared candidates, one set.** Editors declare candidate model states, never coordinates. For the same item and revision, pointer drag and "Move to…" offer the same commands, and shortcuts choose from that set, so every drag move has a keyboard equivalent.
- **E3. Moves are verbatim.** A moved item keeps every stored field, value and spelling, including fields Rondo does not recognise: no invented IDs or names, no re-encoding, no respelling. Only newly created items are encoded.
- **E4. Stale commands are refused.** Every edit command carries the document identity and revision it was prepared against; a mismatch refuses it and leaves the document unchanged. Commands are never rebased. Saved drafts are replayed only under their own reviewed rule (E7 and the draft-baseline rule).
- **E5. Every ending is clean.** Every ending of a gesture, including a completed drop, leaves no listeners, timers or drag state behind. Escape, pointer cancel, closing the editor or unmounting also commits nothing.
- **E6. One gesture, at most one command.** One gesture produces at most one command (one selection, one edit), and none if nothing would change.
- **E7. Saves keep later work.** A save reply never undoes, duplicates or drops edits made while the save was in flight. If the reply cannot be matched safely, the draft is kept unchanged for review.
- **E8. Editing causes no effect.** Designing, dragging, measuring candidates and saving a local draft cause no effect as defined in section 2 (restates M5 for editors). Authorized reads are allowed.
- **E9. The nearest state is shown.** While the pointer is inside the editor, at every supported zoom and scroll position, the candidate shown is the one that lands closest to the grabbed point, apart from a small fixed stickiness.

### M11. A published stack can't fail on its own structure

*Added by the owner on 2026-12-15.*

**Promise.** A stack that passes the publish gates cannot fail at run time on its own structure, types or an unhandled outcome. Malformed specs, unknown fields, mistyped expressions, unconfigured approvals and mutations without a declared failure and reconciliation path are refused before publish, with an explanation.

- **Not promised / assumes:** business correctness of the stack, which stays excluded (section 5); that JDE itself behaves as its recorded contracts say (M9 and drift checks cover that).
- **Counter-example:** a published stack contains a malformed expression that `parseStackSpec` accepts, and an operator's screen crashes when that card opens.
- **Today: violated.** Malformed expressions pass parsing and throw through `assertNever` at run time ([spec.ts:2200](../packages/rondo-stacks/src/spec.ts#L2200)); nothing checks field paths or types in expressions; `isRoleAuthorized` lets anyone approve when a tier's role is empty ([approvals.ts:121](../packages/rondo-stacks/src/approvals.ts#L121)); mutations need no `onFailure` or `reconcileBinding`.
- **Evidence:** R13.B in [`VERIFIABILITY_PLAN.md`](VERIFIABILITY_PLAN.md).

## 4. Package ownership

Every public package also promises that its documented APIs work from packed tarballs on declared runtimes, reject invalid inputs and follow the compatibility policy.

| Package | Owns | Supports |
|---|---|---|
| `jde-wire` | Never reports confirmed without positive evidence; decodes values unchanged | M1, M4 |
| `durable-effects` | One live claim per key; unknown results block; weak storage needs opt-in | M2 |
| `jde-ais`, `jde-jas` | Distinguish definitely unsent from possibly dispatched; missing capabilities fail before dispatch | M1, M2 |
| `jde-orchestrator` | Unedited objects round-trip unchanged; save conflicts are reported | M1, M3 |
| `floor-io` | Values are preserved or rejected | M4 |
| `jde-classic-page` | Accepted archives meet the documented upload rules | M9 |
| `jde-testing` | Fixtures are redacted and marked recorded or assumed | M8, M9 |
| `jde` | Re-exports match the underlying packages | API stability |

M3 and M5–M7 need end-to-end tests, because they depend on how packages are combined.

## 5. Exclusions

| Excluded | Reason |
|---|---|
| Exactly-once, cross-device deduplication | Requires receiver-enforced identity and deduplication |
| Business correctness of stacks and orchestrations | Owned by the author and customer |
| Availability | Depends on JDE, the network and the host |
| Performance, accessibility, audit trail | See owner decisions in section 7 |
| Pre-current journal migration | Owner confirmed zero field journals from v0.1.0–v0.4.0. Before field rollout, supported upgrades must preserve unresolved work or visibly block affected writes pending recovery |

## 6. Fix backlog (R9)

Status at acceptance (source review of `5e7367f`). Each item is fixed test-first: a failing black-box or public-API test that reproduces the violation lands with the fix.

**Critical: wrong, repeated or unapproved effects**

- [x] **1.** Preview forwards some writes to live JDE; fixed: default-deny read-allowlist preview host and exhaustive DurableWriteIntent test (M5). [VisualStudio.tsx:573](../apps/studio/app/stacks/studio/VisualStudio.tsx#L573) — `docked-preview-safety.test.tsx`
- [x] **2.** Quick Publish writes to the connected environment but names the selected one (M3). [PublishPlayerModal.tsx:237](../apps/studio/app/stacks/PublishPlayerModal.tsx#L237) Fixed: Quick Publish defaults to and verifies the connected destination environment, and catalog publish refuses environment mismatches; `publish-dialog-guarantees.test.tsx` (`Quick Publish refuses to name a selected environment that differs from the connected destination`), `jde-catalog-guarantees.test.ts` (`refuses a publish whose declared target environment differs from the actual session envelope`).
- [x] **3.** Wizard publish and rollback use the current session when no target is connected (M3). [PromotionWizardModal.tsx:152](../apps/studio/app/stacks/PromotionWizardModal.tsx#L152) Fixed: wizard publish and rollback require a connected target or a current session whose confirmed environment matches the selected target, otherwise they refuse with an explanation and send nothing; `publish-dialog-guarantees.test.tsx` (`Promotion Wizard refuses to publish or roll back through the current session when that session is not the target`).
- [x] **4.** Classic and Android ship without pins, which turns enforcement off (M6). [host-controller.ts:155](../packages/rondo-stacks/src/host-controller.ts#L155) Fixed: Classic reads packaged pins at boot (`apps/player/app/player/App.test.tsx`); Android embeds the same manifest via Expo app config or MDM, builds `verifyOptions` for every catalog load/refresh, and refuses production catalog stacks when the manifest is missing or malformed; `apps/player-android/src/r9-android-trust.test.tsx`. The contract matrix exercises the real Android managed-config parser, trust resolver and `loadAndroidJdeCatalog` against the World catalog for every environment/host/trust cell (`contracts:check`, `packages/rondo-contracts/src/live.ts`, `packages/rondo-contracts/src/matrix.test.ts`), including negative fixtures for a PD config without a manifest and a boot path that ignores the embedded manifest.
- [x] **5.** Unknown or missing environments, such as `PRODJDE`, skip production policy (M6). [spec-signing.ts:101](../packages/rondo-stacks/src/spec-signing.ts#L101) Fixed: the contract matrix adds `UNKNOWN/PRODJDE` and `EMPTY/` production environment-axis cells and environment-policy refusal probes that run the real classic-page, ignition-web and Android host paths to prove unsigned and unverified Stack payloads are refused; `packages/rondo-contracts/src/live.ts`, `packages/rondo-contracts/src/matrix.test.ts` (`turns the matrix red with item 5 when the real Android catalog treats unknown/missing environments as non-production`).
- [x] **6.** Android runs unsigned demo stacks on a live connection when no catalog stack loads (M6). [App.tsx:947](../apps/player-android/src/App.tsx#L947) Fixed: live catalog never falls back to demos and offline demo mode is explicit and labelled; regression tests in `apps/player-android/src/r9-android.test.tsx` (`R9 item 6 — Android demos run offline only`).
- [x] **7.** Studio publish, promote and rollback forget uncertain work on reload (M2). [jde-catalog.ts:433](../packages/rondo-stacks/src/jde-catalog.ts#L433) Fixed: catalog publish/rollback require a durable journal port and refuse without one; Studio binds publish and rollback to the browser IndexedDB journal and refuses when durable storage is unavailable; `jde-catalog-guarantees.test.ts` (`refuses publish when no durable journal port is provided and sends nothing`), `publish-dialog-guarantees.test.tsx` (`blocks uncertain publish work across a reopened dialog with a new client using durable storage`).
- [x] **8.** The publish claim key omits environment and splits versions from rollback, so conflicting changes can proceed (M2). [jde-catalog.ts:510](../packages/rondo-stacks/src/jde-catalog.ts#L510) Fixed: one durable claim key per `(environment, target identity, stack id)` is shared by publish, promote and rollback; `jde-catalog-guarantees.test.ts` (`uses one claim key per environment, target identity and stack shared by publish and rollback`, `isolates catalog claims by target identity within the same environment`).
- [x] **9.** Tag writes are logged as successful before the Gateway answers (M1). [stack-session.ts:5539](../packages/rondo-stacks/src/stack-session.ts#L5539) Fixed: `StackTagBridge.writeTag` now returns a documented `TagWriteResult` (`confirmed`/`rejected`/`uncertain`), the Perspective bridge awaits `onTagWriteResult`/`onTagWriteRejected` with a timeout, and the session records success only on positive acknowledgement (tests: `r9-c-tag-writes.test.ts` refusal/unknown cases and `r9-c-tag-write-result.test.ts`).
- [x] **10.** Tag writes make no claim, so repeats are not blocked (M2). [stack-session.ts:5539](../packages/rondo-stacks/src/stack-session.ts#L5539) Fixed: tag writes now use a durable `TagWriteWriteIntent` through `runDurableEffect` under a `v2|tag-write|stack|branch|environment|targetIdentity|tagPath` claim key; unknown outcomes block repeats and set recovery instructions (test: `r9-c-tag-writes.test.ts` claim/repeat/reload case and `r9-c-tag-writes.ui.test.tsx`).
- [x] **38.** An empty or missing approval tier role authorizes anyone, and missing/non-numeric/NaN/infinite/negative amounts fall through to a tier instead of refusing (M5). [approvals.ts:121](../packages/rondo-stacks/src/approvals.ts#L121) Fixed: the pure Tier-0 `approval-decision.ts` kernel refuses empty/missing roles and invalid amounts with plain-language reasons unless the tier declares explicit `anyone: true`; preflight lint rejects non-contiguous or overlapping amount tiers, roles missing with no `anyone` marker, and ungated mutations reachable from a decisionBar approval card; `approval-decision.test.ts` (decision table, fast-check monotone/role/total properties, 70/70 AST mutants killed), `approval-r13.test.ts` (defect cases, viewmodel reasons, positive/negative lint fixtures), `wave3-approvals-signals.test.tsx` (UI reason and compact SLA date), `schema-export.test.ts` (JSON Schema `anyone` drift), `phase20-studio.test.tsx` (Studio tier toggle and AI catalog prompt).

**High: broken publishing, misleading data, weak checks**

- [x] **11.** Studio signs with HMAC, which production rejects; fixed on the signing branch (M7). [PromotionWizardModal.tsx:305](../apps/studio/app/stacks/PromotionWizardModal.tsx#L305) Fixed: the `studio-promotion` contract cells emit Ed25519 v2 envelopes accepted by classic-page, ignition-web, and Android under `trust=pinned-ed25519`, and J1 drives Studio's Ed25519 signing UI to publish exact v2 bytes to JPD920 and runs them in a fresh pinned PD Classic Player — `packages/rondo-contracts/src/live.ts`, `e2e/journeys/j1-publish-pd-player.spec.ts`.
- [x] **12.** Quick Publish always sends version 1.0.0, so releases share one archive key (M7). [jde-catalog.ts:593](../packages/rondo-stacks/src/jde-catalog.ts#L593) Fixed: catalog publish requires an explicit release version and Quick Publish exposes a release-version field; `jde-catalog-guarantees.test.ts` (`requires an explicit release version instead of silently reusing 1.0.0`), `publish-dialog-guarantees.test.tsx` (`Quick Publish requires signing for production and sends the operator release version`).
- [x] **13.** Quick Publish never signs (M7). [PublishPlayerModal.tsx:237](../apps/studio/app/stacks/PublishPlayerModal.tsx#L237) Fixed: Quick Publish signs through the shared Ed25519 signing path and passes signing fields, while catalog publish refuses unsigned production or unknown-environment releases and missing key material; `jde-catalog-guarantees.test.ts` (`requires and applies Ed25519 signing for production catalog publishes`), `publish-dialog-guarantees.test.tsx` (`Quick Publish requires signing for production and sends the operator release version`).
- [x] **14.** Publish and rollback report success without reading the stack back (M7). [jde-catalog.ts:606](../packages/rondo-stacks/src/jde-catalog.ts#L606) Fixed: publish reads back the versioned archive bytes and rollback reads back the restored Stack bytes, reporting an unconfirmed outcome unless they match exactly; `jde-catalog-guarantees.test.ts` (`reports publish success only after reading back exactly the bytes written`, `reports rollback success only after reading back exactly the restored bytes`).
- [x] **15.** Publish and rollback do not refuse a live revision changed since review (M7). [jde-catalog.ts:622](../packages/rondo-stacks/src/jde-catalog.ts#L622) Fixed: publish and rollback compare the current live revision with the reviewed revision and refuse on mismatch, and both Studio dialogs capture the reviewed live revision; `jde-catalog-guarantees.test.ts` (`refuses publish and rollback when the live revision changed since review`), `publish-dialog-guarantees.test.tsx` (`Quick Publish refuses a publish when the live revision changed after review`, `Promotion Wizard refuses a publish when the live revision changed after review`).
- [x] **16.** The signed environment is not compared with the target; fixed on the signing branch (M6). [spec-signing.ts:306](../packages/rondo-stacks/src/spec-signing.ts#L306) Fixed: environment-binding refusal probes offer valid Ed25519 v2 envelopes signed for `JDV920`/`JPY920` to a `JPD920` consumer and `JPD920` envelopes to a `JDV920` consumer on classic-page, ignition-web and Android, derived by running the real host paths; `packages/rondo-contracts/src/live.ts`, `packages/rondo-contracts/src/matrix.test.ts` (`turns the matrix red with item 16 when the real Android catalog ignores the signed environment`), and J1 negative control `e2e/journeys/j1-publish-pd-player.spec.ts` (`wrong-environment-valid-ed25519-v2`).
- [x] **17.** The loaded stack's ID is not compared with the catalog entry opened (M6). [host-controller.ts:281](../packages/rondo-stacks/src/host-controller.ts#L281), [catalog.ts:243](../apps/player-android/src/catalog.ts#L243) Fixed: catalog entry ID and signed version are compared with the verified Stack on Classic/web host controller, Ignition and Android, refusing mismatches with an explanation and zero JDE dispatch; `r9-catalog-entry-identity.test.ts`, `r9-catalog-entry-identity.test.tsx`.
- [x] **18.** Publish dialogs compare the session with itself, so the check cannot fail (M3). [PublishPlayerModal.tsx:244](../apps/studio/app/stacks/PublishPlayerModal.tsx#L244) Fixed: dialogs build the reviewed expected envelope from the selected target and compare it with a fresh actual connection envelope at dispatch, while catalog checks declared environment against the session envelope; `publish-dialog-guarantees.test.tsx` (`Quick Publish refuses to name a selected environment that differs from the connected destination`), `jde-catalog-guarantees.test.ts` (`refuses a publish whose declared target environment differs from the actual session envelope`).
- [x] **19.** A configured unreadable row quantity falls back to 1 when no pack quantity resolves; zero and negative row quantities also pass (M4). [stack-session.ts:5791](../packages/rondo-stacks/src/stack-session.ts#L5791) — Fixed: `scan-match-decision.ts` fails closed on configured unusable row quantities (`r9-m4-honest-data.test.tsx` "halts and stages nothing for a missing, malformed, zero or negative configured row quantity").
- [x] **20.** Auto-loaded attachments apply a reply without checking for failure (M4). [stack-session.ts:1900](../packages/rondo-stacks/src/stack-session.ts#L1900) — Fixed: auto-load surfaces failed/thrown replies as a failure notice and keeps failed data out of attachment state (`r9-m4-honest-data.test.tsx` "shows a failure notice and does not apply a failed reply as empty attachments").
- [x] **21.** Incomplete replies without a next-page link show no notice (M4). [stack-session.ts:4011](../packages/rondo-stacks/src/stack-session.ts#L4011) — Fixed: incomplete replies without a next-page link show an incomplete notice naming shown rows and count (`r9-m4-honest-data.test.tsx` "shows an incomplete notice naming the shown count when moreRecords has no next link").
- [x] **22.** Android hard-codes weaker storage without an administrator's choice (M2). [sqlite-runtime-env.ts:245](../apps/player-android/src/storage/sqlite-runtime-env.ts#L245) Fixed: Android defaults to read-only, refuses writes until the `allowUnqualifiedWrites` MDM opt-in, and shows an unqualified-writes notice when enabled; regression tests in `apps/player-android/src/r9-android.test.tsx` (`R9 item 22 — Android read-only by default and visibly unqualified writes`).

**Medium: wording and release evidence**
- [x] **23.** Preview reports blocked writes as `SUCCESS`; fixed: blocked replies settle as simulated errors with a "Blocked (simulated)" label (M5). [VisualStudio.tsx:575](../apps/studio/app/stacks/studio/VisualStudio.tsx#L575) — `docked-preview-safety.test.tsx`
- [x] **24.** Android labels show "Printed" without printer acknowledgement (M1). [withE1HardwareAndMdm.ts:341](../apps/player-android/plugins/withE1HardwareAndMdm.ts#L341) Fixed: transport handoff is reported as "Sent to printer (not confirmed)" and "Printed" requires a printer acknowledgement receipt; regression tests in `packages/rondo-stacks/src/r9-print-ack.test.ts` (`R9 item 24 — truthful label print status`) and `apps/player-android/src/r9-android.test.tsx` (`R9 item 24 — Android label print truthfulness`).
- [x] **25.** The signed Android build is neither tested nor blocked by the emulator test (M9). [native-release.yml:81](../.github/workflows/native-release.yml#L81) Fixed: emulator Maestro runs against the signed release artifact and records its SHA-256 in the job summary, and publishing needs the passing emulator job; `scripts/native-release-workflow.test.ts`.
- [x] **26.** The drift check passes with zero captures (M9). [check-jde-drift.ts:126](../scripts/check-jde-drift.ts#L126) Fixed: zero captures fails closed as no evidence unless `--allow-empty` is explicit; `scripts/jde-drift.test.ts`.
- [ ] **27.** Live evidence is mainly from Tools 9.2.26.2, not the target 9.2.7.2 (M9). [JDE_CLASSIC_PAGES.md:4](../docs/JDE_CLASSIC_PAGES.md#L4)
- [x] **28.** Package CI checks that a Changeset exists, not that its version bump is right (section 4). [ecosystem-release.yml:51](../.github/workflows/ecosystem-release.yml#L51) Fixed: API report diffs are checked against Changeset bump types and wired into ecosystem release CI; `scripts/check-changeset-bumps.test.ts`.
- [x] **29.** The `rawResponse` block shows `{}` on web but nothing on native for a missing value, so the two runtimes disagree and web implies data exists (M4). [DataBlocks.tsx:538](../packages/rondo-stacks/src/blocks/DataBlocks.tsx#L538), [NativeStackBlocks.tsx:1168](../packages/rondo-ui-native/src/NativeStackBlocks.tsx#L1168) Fixed: both renderers resolve the reply through shared `resolveRawResponseViewModel` and show the same "Raw response unavailable." message for a missing or unreadable value, while a real `{}` or object still renders its JSON; regression tests in `packages/rondo-stacks/src/r11-3-raw-response.test.tsx` and `packages/rondo-ui-native/src/r11-3-raw-response.test.tsx`.
- [x] **36.** Offline photo/attachment blobs are lost or overwritten: a 32-bit FNV content id collides, shared blobs have no per-reference ownership, and discard deletes bytes before the durable discard journal commit (M1, M2). [blob-store.ts:69](../packages/rondo-stacks/src/blob-store.ts#L69) Fixed: opaque SHA-256 content ids include bytes, file name and MIME, reused ids verify exact equality and refuse mismatches with `BlobCollisionError`, every staged reference is owned by `(runId, stepId, attachmentIndex)` and released only after its durable confirmation/discard commit (deleted when the last owner releases); `packages/rondo-stacks/src/blob-store.contract.test.ts` (shared `StackBlobStore` conformance suite across memory, sync/async storage and reopen), `packages/rondo-stacks/src/blob-lifetime.model.test.ts` (seeded `fc.asyncProperty` action-sequence model and pinned B1–B3 / discard-commit-failure regressions).

**Editing fidelity (M10, added 2026-12-15)**

- [x] **30.** Moving a step between branches re-encodes it: an invented ID and name reach the wire, `mapFrom` mappings are respelled and unknown types become `Unknown` (M10 E3). [wire-patch.ts:369](../packages/jde-orchestrator/src/wire-patch.ts#L369) Fixed: cross-lane moves use an additive raw `transfer` WirePatch; `wire-transfer.test.ts` (`M10 E3 WirePatch transfer`), `step-transfer.test.ts` (`M10 E3 cross-lane step transfer`, `posts a valid moved row whose wire value equals the original`).
- [x] **31.** A drop commits the document captured at drag start without a revision check, so it can overwrite newer edits or restore an undone one (M10 E4). [OrchestratorStudio.tsx:1966](../packages/rondo-orchestrator/src/OrchestratorStudio.tsx#L1966); the form recorder has the same defect ([FormRecorderPanel.tsx:336](../packages/rondo-orchestrator/src/FormRecorderPanel.tsx#L336), source reading) Fixed: every edit commit goes through a checked commit API carrying the session/load/family/object/revision ticket (and baseline), drag drops commit the moved step derived from the current document and refuse stale tickets without rebasing, the form recorder carries generation and revision and refuses stale drops, and an architecture gate bans captured-document commits with a negative fixture; rejected drops show a plain-language non-modal notice in Studio and the form recorder; `OrchestratorStudio.test.tsx` (`refuses a stale drop after Ctrl+Z during a drag and keeps Redo available`, `shows a plain-language notice when a malformed destination refuses a drop`, `commits a fresh drop and keeps the new Rule through one Undo`), `form-recorder-drag.test.tsx` (`refuses a drop after an action was removed mid-drag`, `refuses a drop from a previous recording session after Stop and restart`), `orchestrator-dst-pbt.test.ts` (`M10 E4 ticketed drag drop — fast-check PBT`), `architecture.test.ts` (`requires every orchestrator edit commit to pass one checked commit API with a revision ticket and current-document updater`).
- [x] **32.** A save reply applies edits made during the save twice (`B, A, C, NEW` became `A, B, C, NEW, NEW`) (M10 E7). [OrchestratorStudio.tsx:2973](../packages/rondo-orchestrator/src/OrchestratorStudio.tsx#L2973) Fixed: a confirmed Save strips exactly the identical submitted prefix through the cursor, otherwise freezes the replay base for conflict review; `late-save.test.tsx` (`M10 E7 Orchestrator Studio late Save replies`), `workbench-doc.test.ts` (`M10 E7 late Save prefix identity`).
- [x] **33.** Drop targets are offset at 85% and 115% zoom because the probe is unscaled (M10 E9). [FlowCanvas.tsx:920](../packages/rondo-orchestrator/src/FlowCanvas.tsx#L920) Fixed: the D2 engine records the grip-local grab offset in unscaled units at pointerdown, each DOM landing projects that same grip point (including size changes), and the choice compares the pointer with landings transformed to client CSS pixels using current scroll, pinned origin and zoom once; `drag-choice.ts` pure scoring/projection, `drag-choice.test.ts`, `declarative-drag.test.tsx` (`chooses correctly at supported zoom levels with off-center grips and different card widths`), `flow-canvas-drag-zoom.test.tsx` (`commits the target chosen at the grabbed point at 85% zoom`, `commits the target chosen at the grabbed point at 115% zoom`).
- [x] **34.** Every finished drag leaks its Escape handler: added with capture, removed without (M10 E5). [declarative-drag.ts:367](../packages/rondo-ui/src/declarative-drag.ts#L367) Fixed: every drag shares one `AbortController` for all window listeners and clears pending frames/timers through an idempotent disposer or owner `AbortSignal`, and all four drag consumers (Flow canvas, form recorder, Logic Extension editor, Stacks VisualStudio) pass their component lifetime signal and use the shared listener/resource ledger; `declarative-drag.test.tsx` (`leaves the ledger clean after a drop and click-suppression expiry, and a later Escape invokes nothing`, `cleans up mid-drag through an idempotent disposer without committing or cancelling`, `cleans up mid-drag through an owner AbortSignal without committing`), `declarative-drag-consumers.test.tsx` (`M10 E5 drag consumers clean up their listeners`), `visual-studio-drag-lifecycle.test.tsx` (`M10 E5 Stacks VisualStudio drag lifecycle`).
- [x] **35.** One click on a flow step fires two selection paths (M10 E6). [FlowCanvas.tsx:972](../packages/rondo-orchestrator/src/FlowCanvas.tsx#L972) Fixed: FlowCanvas dispatches one selection command per gesture through a single callback path (the studio wires only `onSelect`), and a click on the already-selected step or node emits no command; `flow-canvas-selection.test.tsx` (`emits exactly one command for one click when both props are wired`, `emits zero commands when clicking the already-selected step`).
- [x] **37.** Moving a Logic Extension statement from the root into Then or Else loses `lineNumber` and `parameters.vendorOption` and changes `source.value` to `source.dict` (M10 E3). [groovy-lex.ts:869](../packages/rondo-orchestrator/src/groovy-lex.ts#L869), [component-codecs.ts:1181](../packages/jde-orchestrator/src/component-codecs.ts#L1181) Fixed: cross-list moves rebuild decoded `lexDefinition` statements by moving the raw stored rows verbatim and encoding only newly created statements, creating absent branch lists only at index 0 and refusing malformed paths without publishing; `logic-extension-moves.test.ts` (`moves a root statement into Then keeping every stored field and spelling`, `moves a root statement into Else keeping every stored field and spelling`, `moves a Then statement into Else keeping siblings unchanged`, `moves an Else statement into Then keeping siblings unchanged`, `moves a root statement into a nested If branch inside While`, `moves a nested statement back out to root`, `creates an absent branch list only at index 0 and keeps the moved statement verbatim`, `undoes and redoes exact snapshots including an absent branch list`, `refuses malformed destination branch lists without publishing a patch or revision`, `preserves the multiset of statements field-for-field across any sequence of legal moves`).

**Evidence gap, not a known defect:** audit secret redaction across logs and exports (M8).

## 7. Owner decisions (accepted 2026-12-15)

1. **Production trust:** production catalog stacks require pins, including unknown environments; administrators explicitly designate non-production environments. Sites without keys stop until they install them; baked stacks are unaffected.
2. **Android writes:** default to read-only until device storage is qualified; an administrator may explicitly enable visibly unqualified writes per deployment, outside the supported write profile.
3. **First supported release:** only combinations tested every release — Classic Page on the customer's actual Tools release first; Ignition and Android are added as each qualifies.
4. **Performance and accessibility:** not system guarantees yet. WCAG 2.2 AA is a release requirement for operator screens; scan-to-response latency is measured before any target is set.
5. **History:** Rondo's activity history is labelled recovery history, not an audit record; JDE and the relevant effect system's records are the record. Rondo retains what recovery requires.
6. **M10 accepted (2026-12-15):** every editor commits exactly the state it showed; drag and drop follows Declarative Dragging (rules E1–E9). R12 is the evidence.
7. **M11 accepted (2026-12-15):** a stack that passes the publish gates cannot fail on its own structure, types or an unhandled outcome. Business correctness stays excluded. R13.B is the evidence.
