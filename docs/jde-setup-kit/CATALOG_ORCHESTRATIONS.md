# Mode A Catalog Orchestrator Studio Contracts

Create these 4 required (and 1 optional rollback) orchestrations in JD Edwards Orchestrator Studio under your `E1STACKS_BASE` UDO project.

---

## 1. `E1STACKS_ORCH_USERROLES` (Read-Only)
Returns active EnterpriseOne security roles for a user from `F95921` (`V95921`).

- **Input**: `USER` (String) — JDE User ID
- **Step**: Data Request on `V95921` (`F95921`) where `FRUSER = USER` (and active effective dates), returning `FRROLE`.
- **Expected Output Shape**: Standard AIS Data Request `ServiceRequest1.fs_DATABROWSE_V95921.data.gridData.rowset` containing `F95921_FRROLE` (or flat `ROLE`).

---

## 2. `E1STACKS_ORCH_STACKLIST` (Read-Only)
Returns published Stacks authorized for a given JDE role from `F55STACKS`.

- **Input**: `ROLE` (String) — JDE Role (e.g. `WH_OP`, `*ALL`)
- **Step**: Data Request on `F55STACKS` where `ROLE = ROLE` and `STAT = 'PUBLISHED'`, returning `KY`, `DL01`, `DESC`, `CAT`, `OBNM`, `MODE`, `STAT`, `VER`.
- **Expected Output Shape**: `ServiceRequest1.fs_DATABROWSE_F55STACKS.data.gridData.rowset` containing `F55STACKS_*` columns.

---

## 3. `E1STACKS_ORCH_GETSPEC` (Read-Only)
Loads the validated `StackSpec` JSON (or `e1-signed-stack-v2` signed envelope) from `GT55STACKS`.

- **Input**: `NAME` (String) — Media Object key (`F55STACKS_OBNM`)
- **Step**: Attachment / Media Object Request (`Get Text`) on `GT55STACKS` with key `NAME`.
- **Expected Output Shape**: `{ "text": "{...StackSpec JSON...}" }` (or `{ "spec": { ... } }`).

---

## 4. `E1STACKS_ORCH_PUBLISH` (Mutation — Admin / BA Role Only)
Upserts the `F55STACKS` catalog record and stores the `GT55STACKS` Media Object text.

- **Inputs**:
  - `STACK_ID` (String)
  - `STACK_TITLE` (String)
  - `STACK_DESC` (String)
  - `CATEGORY` (String)
  - `ROLE` (String)
  - `VERSION` (String, e.g. `1.0.0`)
  - `MODE` (`QUERY` or `MUTATION`)
  - `STATUS` (`DRAFT` or `PUBLISHED`)
  - `NOTES` (String — release notes)
  - `EXPECTED_LIVE_SHA256` (String — SHA-256 hex digest of the live `GT55STACKS` `[STACK_ID]` bytes reviewed by the operator, or empty string `""` when publishing a brand-new Stack; used for server-side compare-and-swap)
  - `SPEC_JSON` (String — validated `StackSpec` JSON or signed envelope)
- **Steps**:
  1. **CAS Precondition**: Read current active `GT55STACKS` `[STACK_ID]` text (if any) and verify its UTF-8 SHA-256 hex digest equals `EXPECTED_LIVE_SHA256` (`""` when absent). On mismatch, abort with an error so concurrent publishes never clobber each other.
  2. **Version Immutability**: Verify `GT55STACKS` key `${STACK_ID}_v${VERSION}` does **not** already exist. Refuse overwriting an existing version archive; require a new `VERSION`.
  3. Write `SPEC_JSON` to `GT55STACKS` under key `${STACK_ID}_v${VERSION}` (immutable archive) and update active key `${STACK_ID}` (or point `F55STACKS.OBNM` to `${STACK_ID}_v${VERSION}`).
  4. Insert or update `F55STACKS` row with `KY = STACK_ID`, `ROLE = ROLE`, `VER = VERSION`, `STAT = STATUS`, `OBNM = ${STACK_ID}_v${VERSION}`.
- **Security**: Grant Execute permission **only** to Business Analyst / CNC publisher roles (`E1STACKS_ADMIN`). Never grant to floor operators.

---

## 5. `E1STACKS_ORCH_ROLLBACK` (Optional Mutation — Admin / CNC Role Only)
Re-points `F55STACKS` back to a previously archived `GT55STACKS` version key without re-publishing.

- **Inputs**: `STACK_ID` (String), `TARGET_VERSION` (String), `REASON` (String), `EXPECTED_LIVE_SHA256` (String — SHA-256 hex of the reviewed live revision for server-side CAS), `EXPECTED_ARCHIVE_SHA256` (String — required SHA-256 hex digest of the verified `GT55STACKS` archive `${STACK_ID}_v${TARGET_VERSION}` bytes)
- **Steps**:
  1. **Live CAS Precondition**: Verify current active `GT55STACKS` `[STACK_ID]` SHA-256 hex matches `EXPECTED_LIVE_SHA256`; abort on mismatch.
  2. **Archive Integrity Precondition**: Verify `EXPECTED_ARCHIVE_SHA256` is non-empty, `GT55STACKS` key `${STACK_ID}_v${TARGET_VERSION}` exists, and its UTF-8 SHA-256 hex digest equals `EXPECTED_ARCHIVE_SHA256`; abort on missing key or digest mismatch.
  3. Restore active `GT55STACKS` `[STACK_ID]` from `${STACK_ID}_v${TARGET_VERSION}` and update `F55STACKS` rows for `KY = STACK_ID` setting `VER = TARGET_VERSION` and `OBNM = ${STACK_ID}_v${TARGET_VERSION}`.
