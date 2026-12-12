# `F55STACKS` Mode A Catalog Table & `GT55STACKS` Media Object Spec

Use this specification in EnterpriseOne Object Management Workbench (OMW) to store published Stack catalog metadata and JSON definitions natively inside JD Edwards.

---

## 1. Table `F55STACKS` (E1 Stacks Catalog)

Primary Key: `KY` (Stack ID) + `ROLE` (Authorized JDE Role)

| Alias | Column Name | Type | Length | Purpose |
| --- | --- | --- | --- | --- |
| `KY` | `F55STACKS_KY` | String | 40 | Unique Stack ID (`meta.id`, e.g. `inv-transfer-handheld`) |
| `ROLE` | `F55STACKS_ROLE` | String | 15 | Authorized EnterpriseOne role (`*ALL`, `WH_OP`, `INV_MGR`) |
| `DL01` | `F55STACKS_DL01` | String | 60 | Display title (`meta.title`) |
| `DESC` | `F55STACKS_DESC` | String | 120 | Short subtitle / operator description |
| `CAT` | `F55STACKS_CAT` | String | 30 | Launcher category (`Warehouse`, `Receiving`, `Purchasing`) |
| `OBNM` | `F55STACKS_OBNM` | String | 60 | `GT55STACKS` Media Object key holding the active `StackSpec` JSON |
| `MODE` | `F55STACKS_MODE` | String | 10 | `QUERY` or `MUTATION` (derived automatically by Studio on publish) |
| `STAT` | `F55STACKS_STAT` | String | 12 | `DRAFT` or `PUBLISHED` |
| `VER` | `F55STACKS_VER` | String | 20 | Active semantic version (e.g. `1.0.0`, `1.2.0`) |
| `USER` | `F55STACKS_USER` | String | 10 | Last publishing JDE user ID |
| `UPMJ` | `F55STACKS_UPMJ` | Date | 6 | Last updated Julian date |
| `UPMT` | `F55STACKS_UPMT` | Numeric | 6 | Last updated time |

---

## 2. Business View `V55STACKS`

- Single-table Business View over `F55STACKS` exposing all columns above for AIS Data Request (`fs_DATABROWSE_F55STACKS`) filtering by `ROLE` and `STAT = 'PUBLISHED'`.

---

## 3. Media Object Data Structure `GT55STACKS`

| Seq | Alias | Key Description |
| --- | --- | --- |
| 1 | `OBNM` | Media Object key (`<STACK_ID>` or versioned `<STACK_ID>_v<VERSION>`) |

- Stores the validated `StackSpec` JSON (or `e1-signed-stack-v1` signed envelope) as a plain-text Media Object in `F00165` (`GT55STACKS`).
- Recommended max size: `<= 500 KB` per Stack definition (typical warehouse handheld Stack is 6–20 KB).
