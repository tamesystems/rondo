# Starter Warehouse Handheld Orchestration Contracts

These 4 vendor-neutral orchestrations back the built-in Android rugged handheld starter templates in E1 Stacks Studio (`apps/studio/app/stacks/handheld-templates.ts`). Map each orchestration to your site's standard EnterpriseOne application versions in Orchestrator Studio.

---

## 1. Inventory Transfer (`P4113` — `W4113A`)
- **Query**: `ORCH_STOCK_LOOKUP` (or zero-orchestration `F41021` DataBrowse)
  - **Inputs**: `BranchPlant` (`MCU`), `ItemNumber` (`LITM`), `Location` (`LOCN`, optional)
  - **Outputs**: Grid rows with `F41021_LOCN`, `F41021_LOTN`, `F41021_PQOH`, `F41021_UOM1`
- **Mutation**: `ORCH_INVENTORY_TRANSFER`
  - **Inputs**: `BranchPlant`, `ItemNumber`, `FromLocation`, `ToLocation`, `LotNumber` (optional), `Quantity`, `UnitOfMeasure`
  - **JDE Form**: `P4113` / `W4113A` (Inventory Transfers)
  - **Outputs**: `DocumentNumber` (`DOC`), `DocumentType` (`DCT`), `jde__status`
  - **Reconciliation**: Pair with `reconcileBinding` pointing to `ORCH_STOCK_LOOKUP` so Wi-Fi drops mid-transfer let operators verify live `F41021` balances via **Check JDE**.

---

## 2. Purchase Order Receiving (`P4312` — `W4312A` / `W4312F`)
- **Query**: `ORCH_PO_OPEN_LINES` (or `F4311` DataBrowse)
  - **Inputs**: `BranchPlant` (`MCU`), `OrderNumber` (`DOCO`), `OrderType` (`DCTO`, default `OP`)
  - **Outputs**: Open PO lines (`F4311_LNID`, `F4311_LITM`, `F4311_DSC1`, `F4311_UOPN`, `F4311_UOM`, `F4311_LOCN`)
- **Mutation**: `ORCH_PO_RECEIPT`
  - **Inputs**: `BranchPlant`, `OrderNumber`, `OrderType`, `LineNumber`, `ReceiveQuantity`, `Location`, `LotNumber` (optional)
  - **JDE Form**: `P4312` / `W4312F` (PO Receipts)
  - **Outputs**: `ReceiptDocument` (`DOC`), `jde__status`

---

## 3. Cycle Count Entry (`P41240` — `W41240A`)
- **Query**: `ORCH_CYCLE_COUNT_LINES` (or `F4141` DataBrowse)
  - **Inputs**: `BranchPlant` (`MCU`), `CycleNumber` (`CYNO`), `Location` (optional)
  - **Outputs**: Count lines (`F4141_LITM`, `F4141_LOCN`, `F4141_LOTN`, `F4141_TQOH`, `F4141_UOM1`)
- **Mutation**: `ORCH_CYCLE_COUNT_POST`
  - **Inputs**: `BranchPlant`, `CycleNumber`, `ItemNumber`, `Location`, `LotNumber` (optional), `CountedQuantity`
  - **JDE Form**: `P41240` / `W41240A` (Cycle Count Entry)
  - **Outputs**: `Status`, `jde__status`

---

## 4. Item & Location Inquiry (`F41021` — Zero-Orchestration Capable)
- Can be implemented directly via **DataBrowse (`dataService`)** on `F41021` + `F4101` with **zero custom orchestrations**:
  - `targetName: "F41021"`, `targetType: "table"`, `returnControlIDs: "MCU|LITM|LOCN|LOTN|PQOH|HCOM|LOTS"`
  - Pair with `F0005` UDC `41/L` (Lot Status) and native `GT4101` Media Object (`F00165`) panel for floor notes & photos.
