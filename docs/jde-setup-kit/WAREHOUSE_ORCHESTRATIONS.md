# Starter Warehouse Handheld Orchestration Contracts

These orchestrations back the built-in Android rugged handheld starter templates in E1 Stacks Studio ([handheld-templates.ts](../../apps/studio/app/stacks/handheld-templates.ts) and [templates.ts](../../apps/studio/app/stacks/templates.ts)). Map each orchestration to your site's standard EnterpriseOne application versions in Orchestrator Studio.

---

## 1. Inventory Transfer (`P4113` — `W4113A`)
- **Query**: `ORCH_GET_ITEM_AVAILABILITY` (or zero-orchestration `F41021` DataBrowse)
  - **Inputs**: `BranchPlant` (`MCU`), `ItemNumber` (`LITM`), `Location` (`LOCN`, optional)
  - **Outputs**: Grid rows with `F41021_LOCN`, `F41021_LOTN`, `F41021_PQOH`, `F41021_UOM1`
  - **Security**: `WH_OP` (View + Run)
- **Mutation**: `ORCH_INVENTORY_TRANSFER`
  - **Inputs**: `BranchPlant`, `ItemNumber`, `FromLocation`, `ToLocation`, `LotNumber` (optional), `Quantity`, `UnitOfMeasure`
  - **JDE Form**: `P4113` / `W4113A` (Inventory Transfers)
  - **Outputs**: `DocumentNumber` (`DOC`), `DocumentType` (`DCT`), `jde__status`
  - **Security**: `WH_OP` (View + Run)
  - **Reconciliation**: Pair with `reconcileBinding` pointing to `ORCH_GET_ITEM_AVAILABILITY` so Wi-Fi drops mid-transfer let operators verify live `F41021` balances via **Check JDE**.

---

## 2. Purchase Order Receiving (`P4312` — `W4312A` / `W4312F`)
- **Query**: `ORCH_GET_OPEN_PO_LINES` (or `F4311` DataBrowse)
  - **Inputs**: `BranchPlant` (`MCU`), `OrderNumber` (`DOCO`), `OrderType` (`DCTO`, default `OP`)
  - **Outputs**: Open PO lines (`F4311_LNID`, `F4311_LITM`, `F4311_DSC1`, `F4311_UOPN`, `F4311_UOM`, `F4311_LOCN`)
  - **Security**: `WH_OP` (View + Run)
- **Mutation**: `ORCH_POST_PO_RECEIPT`
  - **Inputs**: `BranchPlant`, `OrderNumber`, `OrderType`, `LineNumber`, `ReceiveQuantity`, `Location`, `LotNumber` (optional)
  - **JDE Form**: `P4312` / `W4312F` (PO Receipts)
  - **Outputs**: `ReceiptDocument` (`DOC`), `jde__status`
  - **Security**: `WH_OP` (View + Run)

---

## 3. Cycle Count Entry (`P41240` — `W41240A`)
- **Query**: `ORCH_GET_CYCLE_COUNT_LINES` (or `F4141` DataBrowse)
  - **Inputs**: `BranchPlant` (`MCU`), `CycleNumber` (`CYNO`), `Location` (optional)
  - **Outputs**: Count lines (`F4141_LITM`, `F4141_LOCN`, `F4141_LOTN`, `F4141_TQOH`, `F4141_UOM1`)
  - **Security**: `WH_OP` (View + Run)
- **Mutation**: `ORCH_SUBMIT_CYCLE_COUNT`
  - **Inputs**: `BranchPlant`, `CycleNumber`, `ItemNumber`, `Location`, `LotNumber` (optional), `CountedQuantity`
  - **JDE Form**: `P41240` / `W41240A` (Cycle Count Entry)
  - **Outputs**: `Status`, `jde__status`
  - **Security**: `WH_OP` (View + Run)

---

## 4. Item & Location Inquiry (`F41021` — Zero-Orchestration Capable)
- Uses `ORCH_GET_ITEM_AVAILABILITY` or direct **DataBrowse (`dataService`)** on `F41021` + `F4101` with **zero custom orchestrations**:
  - `targetName: "F41021"`, `targetType: "table"`, `returnControlIDs: "MCU|LITM|LOCN|LOTN|PQOH|HCOM|LOTS"`
  - Pair with `F0005` UDC `41/L` (Lot Status) and native `GT4101` Media Object (`F00165`) panel for floor notes & photos.
