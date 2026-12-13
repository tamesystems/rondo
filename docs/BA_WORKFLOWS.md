# Real-World JD Edwards Business Analyst Workflows (Gherkin Specification & Capability Map)

This document captures **8 verified, real-world JD Edwards EnterpriseOne Business Analyst (BA) workflows** drawn from named customer presentations at **Quest BLUEPRINT 4D** and **INFOCUS**, Oracle LearnJDE customer stories, *The JDE Connection* podcast, and JDE partner implementation demos.

Each workflow is specified in **Gherkin (`Feature` / `Background` / `Scenario`)** so BAs, solution architects, and Rondo engineers share an executable behavioral contract. Every scenario explicitly tags what Rondo supports today (`✅ Supported`), what works with a workaround (`🟡 Partial`), and **where Rondo still needs to grow (`🔴 Gap`)**.

> **Related docs:** [`ROADMAP.md`](./ROADMAP.md) · [`ARCHITECTURE.md`](./ARCHITECTURE.md) · [`JDE_HOST_SURFACE.md`](./JDE_HOST_SURFACE.md) · [`JDE_ORCHESTRATOR_STUDIO_SURFACE.md`](./JDE_ORCHESTRATOR_STUDIO_SURFACE.md)

---

## Capability Legend & Growth Gap Registry

| Tag | Meaning |
|---|---|
| `✅ Supported` | Runs today in Rondo v1.2 (`StackSpec` + `@tamesystems/rondo-host` / `rondo-ui` / `rondo-ui-native` / `rondo-ignition-web`) with zero custom C/NER code. |
| `🟡 Partial` | Core flow runs today, but secondary ergonomics or automation rely on native JDE Orchestrator/Workflow setup outside `StackSpec`. |
| `🔴 Gap` | Capability **not yet supported** in Rondo — tracked below as a concrete product growth requirement. |

### Product Growth Gaps Uncovered by Real Customer Workflows (Closed in Phase 20 — Rondo v2.0 ✅)

| Gap ID | Capability Delivered | Real Customer Drivers | Rondo v2.0 Implementation |
|---|---|---|---|
| `@gap:workflow-routing` | **✅ Closed (Wave 3):** Declarative `spec.approvals` Multi-Tier Matrix, SLA timers, `decisionBar` & JDE Workflow Export | Paul Mueller Co., Belt Railway, FCL, Cardinal Glass | `packages/rondo-stacks/src/approvals.ts`, `WorkflowBlocks.tsx`, `NativeStackBlocks.tsx`, `exportJdeApprovalWorkflowBlueprint` + Studio & MCP export. |
| `@gap:guest-portal` | **✅ Closed (Wave 3):** Optional Mountable `Rondo Portal Gateway` (Scoped Kiosk + External Invite HMAC tokens) | Paul Mueller Co., Hawkins Inc., APEX/VBCS vendor portals | `packages/rondo-packager/src/portal-gateway.ts` (`createPortalGatewayHandler`, zero mandatory middleware). |
| `@gap:inline-pdf-viewer` | **✅ Closed (Wave 1):** Side-by-Side Inline PDF & Image `DocumentViewer` on Desktop `e1` Classic Pages | Belt Railway, FCL (AP invoice PDFs), QA Lot COA inspection | `attachments` (`preview: 'inline' \| 'split'`, `autoLoad: true`) in `WorkflowBlocks.tsx` + `ais-enterprise.ts` MIME inference. |
| `@gap:external-actionable-push` | **✅ Closed (Wave 3):** Microsoft Teams Adaptive Card v1.5 Builder & Signed Approval Callback Handler | Terillium / IT Convergence WO-delay alerts, remote PO/voucher approvals | `buildTeamsApprovalCard` + signed `/api/portal/callbacks/approval` + pluggable `GatewayWorkflowAdapter` in `portal-gateway.ts`. |
| `@gap:continuous-peripheral-stream` | **✅ Closed (Wave 3):** Continuous `gatewayStream` Signal Bridge & Rolling-Window SPC Engine | Hadrian Manufacturing (dock-door RFID gates), AMPI (inline checkweighers) | `packages/rondo-stacks/src/signal-stream.ts` (`computeSpcWindowStats`, `StackSignalBridge`) + `ba-checkweigher-spc-monitor`. |
| `@gap:multi-entity-saga` | **✅ Closed (Wave 2):** Client-Visible Durable `spec.transactions` Saga with `$step.<id>.*` & Step Recovery | Hawkins Inc. Customer Onboarding, Quest Item Master onboarding | `mutation-journal.ts`, `transaction-runner.ts`, XState v6 `transactionJournalFSM`, and `StackRenderer.tsx` step-recovery banner. |
| `@gap:cafeone-live-sync` | **✅ Closed (Wave 1):** Live Bidirectional CafeOne Parent-Row `Signal` Listener (`source: 'cafeone'`) | MacLean-Fogg / Fluidmaster BI-to-Action & 360° CSR Workbenches | `subscribeCafeOneInterconnect` in `@tamesystems/rondo-host` + reactive `spec.resources` in `StackSession` + `ba-supply-chain-cafeone-triage`. |
| `@gap:offline-media-queue` | **✅ Closed (Wave 2):** Content-Addressed `StackBlobStore` + Deferred `$step.<id>.*` Media Object Outbox | Martin Marietta remote quarry/field equipment inspections | `packages/rondo-stacks/src/blob-store.ts` + `mediaObjectKeyExpr` in `transaction-runner.ts` + `ba-cam-equipment-inspection`. |

---

## Workflow 1: Cycle Count Launch, Floor Entry & Electronic Variance Approval

- **Real-World Source:** **Paul Mueller Company** — ERP Business Analyst Corey Boettler, *Quest Oracle Community / INFOCUS* ([Quest case study](https://questoraclecommunity.org/)).
- **Documented Customer Impact:** Creating a single cycle count in native JDE required **up to 24 clicks**, and inventory adjustments relied on walking paper sign-off sheets across departments. Simplified E1 pages + web floor entry + electronic approval routing + Orchestrator cut cycle-count setup time by **80% (2+ hours → 15 minutes)** and shrank approval turnaround from days to hours with full audit traceability.
- **JDE Footprint:** `P41240` (Cycle Count Review), `P4114` (Inventory Adjustments), `F4141` (Cycle Count Transaction), `F41021` (Item Location).
- **Rondo Templates:**
  - `ba-cycle-count-approval` (*Cycle Count Launch & Variance Approval* — `e1` + `android`) in [`lighthouse-templates.ts`](../apps/studio/app/stacks/lighthouse-templates.ts)
  - `handheld-cycle-count` (*Cycle Count Entry* — `e1` + `android`) in [`handheld-templates.ts`](../apps/studio/app/stacks/handheld-templates.ts)

```gherkin
Feature: Cycle Count Launch, Floor Entry, and Electronic Variance Approval
  As an Inventory Planner and Shop-Floor Counter
  I want to launch cycle counts in one click, capture counts on the floor without paper,
  and approve or recount variances electronically
  So that we eliminate 24-click JDE navigation and hand-carried adjustment forms.

  Background:
    Given the user is signed in with branch plant "00030"
    And live JDE UDCs are loaded for reason codes "41/RC"

  @supported @template:ba-cycle-count-approval
  Scenario: Planner launches a new cycle count in one click
    Given the planner opens the "Launch & Triage" card on an E1 Classic Page
    When the planner selects Cycle Count Category "A-MOVERS" and clicks "Launch Cycle Count"
    And confirms the mutation prompt
    Then Rondo checkpoints the request before dispatch
    And invokes orchestration "ORCH_LAUNCH_CYCLE_COUNT" (P41240)
    And refreshes the open variance queue from F4141

  @supported @template:handheld-cycle-count
  Scenario: Floor counter records a zero-quantity physical count on a rugged handheld
    Given the counter opens the "Cycle Count Entry" stack on a Zebra/Honeywell handheld
    When the counter scans barcode "LOC-A-01-02" and item "210-STL-045"
    And enters physical count "0" (zero is valid, distinct from blank)
    And confirms "Submit Count"
    Then Rondo submits count "0" as a string/number without treating it as empty
    And never auto-replays if the Wi-Fi connection drops mid-post, locking behind GuardedReconcileNotice

  @supported @template:ba-cycle-count-approval
  Scenario: Supervisor reviews variance thresholds and approves or triggers a recount
    Given open F4141 count rows are loaded with automatic row-rule highlighting for variances above 5%
    When the supervisor opens a highlighted variance row on the "Variance Detail" card
    And clicks "Approve & Post Adjustment" with reason code "CC"
    Then Rondo confirms the adjustment and invokes "ORCH_APPROVE_COUNT_VARIANCE" (P4114)
    And records the audit outcome in the session activity log

  @gap:guest-portal @gap:workflow-routing
  Scenario: Non-JDE shop-floor counter submits count and triggers multi-tier dollar escalation
    Given a shop-floor employee does not hold a named JD Edwards user license
    When the employee submits a count variance exceeding "$5,000" via a kiosk browser
    Then Rondo routes the count through a scoped kiosk service-account session
    And automatically escalates approval from Warehouse Supervisor to Plant Controller
    And notifies the next approver when a 24-hour SLA timer expires
    # Current status: @gap:guest-portal (no non-JDE kiosk seat mode yet) and
    # @gap:workflow-routing (threshold escalation lives in JDE Workflow, not StackSpec).
```

---

## Workflow 2: Guided Customer & Master Data Onboarding Wizard

- **Real-World Source:** **Hawkins, Inc.** — *BLUEPRINT 4D* (*"How Hawkins, Inc. Leveraged Orchestrations for Automation & Efficiency"*, 140+ orchestrations deployed by a lean team); **Quest Oracle Community** (*"Optimizing Item Master Data Flow through JD Edwards Orchestrator"*); **GSI / ERP Suites** customer demos.
- **Documented Customer Impact:** Manual customer or supplier setup requires navigating 4–6 JDE applications (`P01012` Address Book, `P03013` Customer Master, Billing Instructions, Credit Limits, Category Codes), taking 5–10 minutes per record with frequent copy/paste errors. Guided front-end forms backed by Orchestrator cut onboarding time by >60%, eliminated duplicate Tax IDs, and allowed field reps to submit online sample orders without emailing spreadsheets.
- **JDE Footprint:** `P01012` / `F0101` (Address Book), `P03013` / `F03012` (Customer Master), `P0401` (Supplier Master), `P4101` / `P41026` (Item Master), `F0005` (UDCs: `01/ST`, `00/CR`, `01/01`).
- **Rondo Template:** `ba-customer-onboarding` (*Customer Onboarding Wizard*) in [`lighthouse-templates.ts`](../apps/studio/app/stacks/lighthouse-templates.ts)

```gherkin
Feature: Guided Customer Onboarding Wizard (P01012 + P03013)
  As a Customer Master Data Steward or Sales Operations BA
  I want a single guided wizard that checks for duplicates, enforces UDC standards,
  and creates Address Book and Customer Master records atomically
  So that new accounts are onboarded in under 2 minutes without jumping across 5 JDE screens.

  Background:
    Given the steward opens the "Customer Onboarding Wizard" inside an E1 Classic Page
    And live JDE UDCs are populated for Search Type "01/ST", Credit Message "00/CR", and Payment Terms

  @supported @template:ba-customer-onboarding
  Scenario: Duplicate Tax ID and Alpha Name check before creation
    Given the steward is on Step 1 "Duplicate Check"
    When the steward enters Alpha Name "Midwest Steel" and Tax ID "36-4120981"
    And clicks "Check Existing Accounts"
    Then Rondo queries F0101 via "ORCH_CHECK_CUSTOMER_DUPLICATE"
    And displays any matching Address Book numbers with leading zeros preserved as strings
    And allows proceeding to Step 2 "Account & Credit Setup" only after review

  @supported @template:ba-customer-onboarding
  Scenario: Validated Address Book + Customer Master submission with reconciliation and welcome email
    Given the steward completes required fields on Step 2 (Alpha Name, Search Type "C", Credit Limit, Currency "USD", Branch Plant "00030")
    And form validation rules confirm Credit Limit is non-negative and Tax ID is present
    When the steward advances to Step 3 "Review & Create" and confirms "Create Customer in JDE"
    Then Rondo checkpoints the request and calls "ORCH_CREATE_CUSTOMER" (P01012 + P03013)
    And if the response is unconfirmed, GuardedReconcileNotice offers "Check JDE" using F0101 duplicate lookup
    And after confirmed creation, the steward can click "Email Credit Team" (sendE1Email) or "Open in P03013" (openE1App)

  @gap:multi-entity-saga @gap:guest-portal
  Scenario: External vendor self-service onboarding with step-level saga resume
    Given a prospective supplier receives a one-time external onboarding link
    When the supplier uploads a W-9 PDF and submits banking details without a JDE login
    And Step 1 creates Address Book AN8 "0088412" but Step 2 fails credit/bank validation in P0401
    Then Rondo shows a client-visible Saga Recovery banner preserving AN8 "0088412"
    And lets the steward fix the failing field and resume Step 2 without creating a duplicate Address Book record
    # Current status: @gap:guest-portal (external unauthenticated portal) and
    # @gap:multi-entity-saga (client-visible multi-step compensation/resume across zero-orchestration formService writes).
```

---

## Workflow 3: Equipment Inspection & Reliability Maintenance Work Order (CAM)

- **Real-World Source:** **Martin Marietta** — Hari Bethanaboina, *BLUEPRINT 4D* (*"Transforming Equipment Maintenance: Journey from Simple Routines to Reliability Centered Maintenance"*); **Microsoft Power Apps + JDE Orchestrator** field-service partner demos.
- **Documented Customer Impact:** Field mechanics and plant reliability inspectors struggled with heavy CAM desktop grids (`P1201`, `P13714`, `P17714`) and paper inspection clipboards. Mobile asset barcode scanning + meter capture + defect photo attachments + instant follow-up work order generation improved work-order reliability and eliminated end-of-shift re-keying.
- **JDE Footprint:** `P1201` / `F1201` (Asset Master), `P13714` / `P17714` / `F4801` (Equipment Work Order), `P12115` (Meter Readings), `F00165` (Media Objects `GT1201`), `F0005` (`00/PR`, `12/ES`).
- **Rondo Template:** `ba-cam-equipment-inspection` (*Equipment Inspection & Maintenance WO*) in [`lighthouse-templates.ts`](../apps/studio/app/stacks/lighthouse-templates.ts)

```gherkin
Feature: Mobile Equipment Inspection and Maintenance Work Order Creation (CAM)
  As a Plant Reliability Technician or Field Mechanic
  I want to scan an equipment asset tag, record meter hours and inspection findings,
  capture GPS and sign-off, and generate a JDE Maintenance Work Order on site
  So that equipment faults enter EnterpriseOne immediately with accurate field evidence.

  Background:
    Given the technician opens "Equipment Inspection & Maintenance WO" on Android, iOS, or E1 Classic Page
    And live UDCs are available for Work Order Priority "00/PR" and Equipment Status "12/ES"

  @supported @template:ba-cam-equipment-inspection
  Scenario: Scan asset tag, verify live Asset Master details, and record meter reading
    When the technician scans asset barcode "EQ-10482"
    Then scan rules strip prefix "EQ-" into state key "assetNumber"
    And Rondo queries F1201 via "ORCH_GET_ASSET_DETAIL"
    And displays Asset Description, Serial Number, Location, and Last Meter Hours
    When the technician enters current meter reading "4825" and selects Condition "NEEDS_REPAIR" and Priority "2"
    And captures GPS site coordinates and inspector signature
    And confirms "Create Maintenance WO"
    Then Rondo posts "ORCH_CREATE_CAM_WO" (P13714) with offlineQueueable enabled
    And preserves GuardedReconcileNotice with F4801 check if connectivity drops mid-request

  @supported @partial
  Scenario: Attach inspection notes and defect photo to the asset or work order
    Given an online connection is active
    When the technician adds an inspection note or uploads a compressed camera photo
    Then Rondo writes the Media Object attachment to F00165 via native AIS file/text endpoints

  @gap:offline-media-queue
  Scenario: Offline quarry inspection queues both a new Work Order and linked defect photos
    Given the technician is in a quarry pit with zero cellular connectivity
    When the technician submits a new Maintenance Work Order and captures 3 defect photos
    Then the offline SQLite outbox queues the WO creation AND the 3 compressed binary photos
    And upon reconnecting, Rondo creates the WO first, captures the newly assigned JDE DOCO,
    and automatically uploads the 3 photos to F00165 using key "$prev.DOCO"
    # Current status: @gap:offline-media-queue (JSON mutations queue offline today,
    # but binary F00165 photo uploads with deferred $prev.DOCO key binding are not yet supported).
```

---

## Workflow 4: AP 3-Way Match Exception Triage & Voucher Approval

- **Real-World Source:** **Belt Railway**, **Federated Co-operatives Limited (FCL)**, and **Cardinal Glass Industries** — *BLUEPRINT 4D* (*"Fully Automated AP Processing within JD Edwards"* with SCANMAN / Orchestrator); **GSI / ERP Suites** PO & Voucher approval implementations.
- **Documented Customer Impact:** High-volume AP vouchers failing 2-/3-way PO receipt matching stalled in manual email chains between AP clerks, buyers, and approvers, causing missed early-payment discounts and late fees. Centralizing exceptions in a filterable queue with attached invoices, 1-click approve/reject routing, and automated buyer escalation eliminated manual tracking spreadsheets.
- **JDE Footprint:** `P0411` / `F0411` (AP Ledger / Voucher Entry), `P4314` (Voucher Match), `P43081` (PO Approvals), `F00165` (`GT0411` Invoice PDFs).
- **Rondo Template:** `ba-ap-voucher-exceptions` (*AP 3-Way Match Exception & Voucher Approval*) in [`lighthouse-templates.ts`](../apps/studio/app/stacks/lighthouse-templates.ts)

```gherkin
Feature: AP 3-Way Match Exception Triage and Voucher Approval (P0411 / P43081)
  As an Accounts Payable Analyst or Cost-Center Approver
  I want a unified exception workbench showing mismatched vouchers, tolerance breakdowns,
  invoice attachments, and one-click approve, hold, or buyer-escalation actions
  So that invoices clear before due dates without email bottlenecks.

  Background:
    Given the analyst opens "AP 3-Way Match Exception & Voucher Approval" in an E1 Classic Page
    And open voucher exceptions are loaded from F0411 via "ORCH_GET_AP_EXCEPTIONS"

  @supported @template:ba-ap-voucher-exceptions
  Scenario: Cross-filter AP exception queue by variance reason and highlight over-tolerance rows
    Given KPI metrics show Open Exceptions, Total At-Risk Amount, and Over-Tolerance Count
    And a horizontal bar chart aggregates At-Risk Amount by Exception Reason (Price Variance, Qty Variance, Missing Receipt)
    When the analyst clicks the "Price Variance" bar
    Then the exception table filters to matching rows
    And rows with variance over "$5,000" display a danger highlight via declarative rowRules

  @supported @template:ba-ap-voucher-exceptions
  Scenario: Review exception drawer, approve or reject voucher, and escalate to buyer
    When the analyst selects a voucher row to open the "Voucher Review" drawer
    And reviews Media Object notes from GT0411 and supplier/PO facts
    And either clicks "Approve for Payment" (ORCH_AP_VOUCHER_DECISION) with confirmation
    Or clicks "Escalate to Buyer" (sendE1Email) pre-populated with voucher number, PO, and variance
    Or clicks "Open in P0411" (openE1App) for deep accounting adjustment
    Then Rondo enforces confirmation and durable checkpointing on every mutation

  @gap:inline-pdf-viewer @gap:external-actionable-push @gap:workflow-routing
  Scenario: Side-by-side inline PDF invoice inspection and remote Microsoft Teams approval
    Given the voucher has a scanned multi-page supplier invoice PDF stored in F00165
    When the analyst opens the "Voucher Review" drawer on desktop
    Then the right pane renders the PDF inline with zoom and page controls next to the JDE line items
    And if the variance exceeds the analyst's "$10,000" approval limit, Rondo dispatches an
    actionable Microsoft Teams Adaptive Card to the VP of Procurement with 1-click Approve/Reject
    # Current status: @gap:inline-pdf-viewer (desktop web shows MO notes/metadata, not embedded PDF canvas),
    # @gap:external-actionable-push (no native Teams/Slack Adaptive Card callback runtime), and
    # @gap:workflow-routing (dollar-limit approval matrix lives outside StackSpec).
```

---

## Workflow 5: RFID-Enabled Dock Receiving, Ship Confirmation & Autonomous Carton Labeling

- **Real-World Source:** **Hadrian Manufacturing / World Dryer** — *INFOCUS & BLUEPRINT 4D* (*"Increasing Value of WMS with RFID + E1 Orchestrator"*); **Cardinal Glass Industries** — *Quest / BLUEPRINT 4D* (autonomous end-user carton/container code generation & dynamic shipment route updates).
- **Documented Customer Impact:** Eliminated slow one-by-one barcode scanning at shipping/receiving docks by sweeping multiple UHF RFID carton tags in one trigger pull, let dock clerks generate carton labels and update shipment routes autonomously without IT tickets, and posted real-time confirmations straight into EnterpriseOne.
- **JDE Footprint:** `P4312` (PO Receipts), `P4205` (Ship Confirmation), `P4915` / `F49211` (Transportation / Shipment Routing), ZPL label printing (`:9100` / Bluetooth).
- **Rondo Template:** `ba-rfid-ship-confirm` (*RFID Ship Confirm & Carton Label*) in [`lighthouse-templates.ts`](../apps/studio/app/stacks/lighthouse-templates.ts)

```gherkin
Feature: RFID Dock Ship Confirmation, Route Update, and ZPL Carton Labeling (P4205 / P4915)
  As a Shipping Dock Coordinator
  I want to sweep a pallet of UHF RFID cartons in one pull, verify against the JDE shipment,
  confirm shipment, and print a ZPL pallet/carton label immediately
  So that trucks leave on time without manual barcode loops or IT tickets for carton codes.

  Background:
    Given the coordinator opens "RFID Ship Confirm & Carton Label" on a Zebra RFD40 handheld or E1 page

  @supported @template:ba-rfid-ship-confirm
  Scenario: Multi-EPC RFID sweep, shipment lookup, confirmed post, and ZPL label print
    When the coordinator enters or scans Shipment Number "SHP-88410" and loads shipment lines
    And pulls the UHF RFID trigger to capture deduplicated EPC carton tags in the rfidBatch field
    And enters Carrier Route "MIDWEST-EXP-02"
    And confirms "Confirm Shipment in JDE"
    Then Rondo checkpoints and invokes "ORCH_RFID_SHIP_CONFIRM" (P4205 / P4915) with reconciled retry guard
    And on success enables "Print ZPL Pallet Label" sending sanitized ZPL to the dock printer endpoint

  @gap:continuous-peripheral-stream
  Scenario: Unattended fixed dock-door RFID portal auto-confirms pallets as forklifts pass through
    Given a fixed Impinj or Zebra FX9600 portal reader monitors Dock Door 4 continuously
    When a forklift drives a tagged pallet through the dock gate without any handheld operator interaction
    Then an always-on Gateway event listener groups the portal reads, verifies the active dock assignment,
    and triggers the JDE ship-confirm orchestration automatically while flashing a stack-light ack
    # Current status: @gap:continuous-peripheral-stream (Rondo supports operator-initiated handheld rfidBatch
    # sweeps and Ignition HMI OPC-UA tags, not unattended fixed-reader TCP/LLRP portal daemons).
```

---

## Workflow 6: Plant-Floor Production Completion, Checkweigher QA & DSI Mobile Replacement

- **Real-World Source:** **Associated Milk Producers Inc. (AMPI)** — *BLUEPRINT 4D* (replacing legacy DSI mobile tools with Orchestrator-backed mobile UIs + paperless checkweigher/overpack QA checks); **MacLean-Fogg** — *BLUEPRINT 4D* (*"Streamlining Production Reporting with Orchestrations and Custom Applications"*).
- **Documented Customer Impact:** Replaced expensive legacy third-party DSI mobile frameworks with lightweight Orchestrator-driven screens, integrated real-time scale weights to cut product overpack/giveaway losses, and unified multi-plant production reporting on EnterpriseOne 9.2 without base-code customizations.
- **JDE Footprint:** `P31114` (Work Order Completions), `P31113` (Material Issue), `P3711` (Quality Test Results), `F4801` / `F41021`.
- **Rondo Templates (Already Shipped):**
  - `ignition-wo-completion` (*Work Order Completion + Scale Weight*) in [`ignition-templates.ts`](../apps/studio/app/stacks/ignition-templates.ts)
  - `ignition-scrap-reporting` (*Production Scrap & Reason Reporting*) in [`ignition-templates.ts`](../apps/studio/app/stacks/ignition-templates.ts)
  - `ignition-material-issue` (*Line Material Issue & Lot Consumption*) in [`ignition-templates.ts`](../apps/studio/app/stacks/ignition-templates.ts)

```gherkin
Feature: Plant-Floor Production Completion and Checkweigher Quality Verification (P31114)
  As a Packaging Line Operator
  I want to complete work orders directly from a plant-floor HMI or rugged handheld
  using live verified scale weight with automatic PLC quality gates
  So that we replace legacy DSI terminals and eliminate paper weight logs and overpack giveaway.

  @supported @template:ignition-wo-completion
  Scenario: OPC-UA quality-gated work order completion with PLC handshake
    Given the Ignition Perspective HMI binds PLC tags "scaleNetWeight", "plcLineRun", and "plcAckComplete"
    When "scaleNetWeight" quality is "Bad" or "Uncertain"
    Then Rondo disables "Complete Work Order" and refuses to coerce the bad tag to 0
    When "scaleNetWeight" quality is "Good" with net weight "48.20 lb"
    And the operator confirms "Complete Work Order"
    Then Rondo checkpoints via Gateway SQLite, posts P31114 completion via /data/e1-stacks/*,
    and writes "plcAckComplete = true" ONLY inside onSuccess after JDE confirms

  @gap:continuous-peripheral-stream
  Scenario: High-speed inline checkweigher captures statistical overpack SPC charts continuously
    Given a conveyor checkweigher inspects 60 cartons per minute
    When 5 consecutive cartons drift above the target weight upper control limit
    Then the plant screen streams a live rolling SPC control chart and auto-creates a JDE Quality Exception
    # Current status: @gap:continuous-peripheral-stream (Rondo charts aggregate snapshot rowsets;
    # live streaming time-series SPC charts and high-frequency edge buffering remain in Ignition Perspective / Historian).
```

---

## Workflow 7: Supply Chain Exception Sync — Work Order Delay to Sales Order & Credit Triage

- **Real-World Source:** **Fluidmaster** — *BLUEPRINT 4D* (*P-050476: Fluidmaster's Data-Driven Journey with Orchestrator and DAS*); **Terillium / IT Convergence** JDE Supply Chain customer panels; **Oracle UX One** Alert-Analyze-Act reference architecture.
- **Documented Customer Impact:** When material shortages shift a manufacturing work order's completion date (`F4801`), linked sales order promise dates (`F4211`) lagged behind until someone phoned Customer Service. Linking BI/Watchlist exception dashboards directly to Orchestrator actions synchronized procurement, manufacturing, credit holds (`P42070`), and CSR communication in real time.
- **JDE Footprint:** `P48013` / `F4801` (Work Orders), `P4210` / `P42070` / `F4201` / `F4211` (Sales Orders & Held Orders), `F03B11` (Customer AR Aging).
- **Rondo Templates (Already Shipped):**
  - `triage-dashboard` (*Operations Triage Dashboard*) & `ux-one-workspace` (*UX One Alert-Analyze-Act*) in [`templates.ts`](../apps/studio/app/stacks/templates.ts)

```gherkin
Feature: Operations Exception Triage and Credit/Schedule Hold Resolution
  As a Customer Service Lead or Credit Analyst
  I want a Watchlist-driven triage dashboard showing held orders, live AR exposure,
  and one-click hold release or customer-service escalation
  So that delayed orders are resolved proactively before shipment dates slip.

  @supported @template:triage-dashboard @template:ux-one-workspace
  Scenario: Watchlist KPI drill-down to single-order release with Media Object audit trail
    Given Watchlist KPI tiles highlight held orders exceeding threshold
    When the analyst clicks a hold-code bar in the chart to filter the exception queue
    And selects an order to inspect live F03B11 AR balance and GT4201 notes
    And confirms "Release Hold" (P42070)
    Then Rondo executes the release orchestration and updates the queue immediately

  @gap:cafeone-live-sync @gap:external-actionable-push
  Scenario: Embedded CafeOne live row-sync and proactive Teams notification on WO date slip
    Given the Rondo Stack is embedded inside a native JDE P48013 CafeOne layout
    When the planner clicks a different Work Order row in the parent P48013 grid
    Then the embedded Rondo Stack refreshes its linked Sales Order impact panel immediately without reloading the iframe
    And clicking "Notify CSR Channel" posts a formatted alert card into Microsoft Teams
    # Current status: @gap:cafeone-live-sync (initial URL cafeOneParams hydrate on load, but live parent-row
    # postMessage notifications are not wired yet) and @gap:external-actionable-push.
```

---

## Workflow 8: Lot Expiration & Quality Hold Workbench

- **Real-World Source:** **Oracle JD Edwards Form Extension + Watchlist + Orchestrator** customer reference presentations; **Quest INFOCUS** (*"Material Receiving, Receipt Routing, and Orchestrations"*).
- **Documented Customer Impact:** Inventory and quality managers missed upcoming lot retest and expiration dates buried in Lot Master (`F4108`) tables, risking regulatory non-compliance and spoiled stock. Exposing expiration thresholds via Watchlists + one-click lot hold/release (`P4108`) shifted QA from reactive write-offs to proactive quarantine.
- **JDE Footprint:** `P4108` / `F4108` (Lot Master), `F41021` (Item Location), `F00165` (`GT4108` COA attachments), `F0005` (`41/L` Lot Status Codes).
- **Rondo Template:** Uses Rondo's `triage-dashboard` / `guided-update` patterns (or `ba-cycle-count-approval` approval structure) with `F4108` Data Service + `41/L` UDC dropdown + `F00165` notes.

```gherkin
Feature: Proactive Lot Expiration and Quality Hold Management (P4108)
  As a Quality Assurance Specialist
  I want to see lots approaching retest or expiration dates sorted by urgency
  and place or release JDE Lot Status holds with an audit note in one screen
  So that expired or unverified material never ships to customers.

  @supported
  Scenario: Filter expiring lots and apply a Quality Quarantine lot status code
    Given the QA specialist opens the Lot Expiration Workbench filtered to Branch Plant "00030"
    And rows within 14 days of expiration are highlighted in warning/danger tones via rowRules
    When the specialist selects lot "LOT-2026-081A", chooses Lot Status "Q" (Quarantine, UDC 41/L),
    adds a Media Object audit note, and confirms "Update Lot Status"
    Then Rondo updates the lot status via P4108 orchestration with confirmation and durable checkpointing

  @gap:inline-pdf-viewer
  Scenario: Verify supplier Certificate of Analysis (COA) PDF inline before releasing lot hold
    Given a supplier COA PDF is attached to GT4108 in F00165
    When the QA specialist opens the lot detail drawer on desktop
    Then the COA PDF renders side-by-side next to the lot status release controls
    # Current status: @gap:inline-pdf-viewer.
```

---

## Summary Coverage Matrix (Rondo v2.0 vs. Real-World BA Demand)

| # | Real-World Workflow | Named Customer Source | Shipped Template ID | Rondo v2.0 Readiness | Phase 20 Primitives Closing Prior Gaps |
|---|---|---|---|---|---|
| 1 | Cycle Count Launch & Variance Approval | **Paul Mueller Company** | `ba-cycle-count-approval` + `handheld-cycle-count` | **100%** | `resources`, `selectStateKey`, `approvals`, optional `portal-gateway.ts` Kiosk mode |
| 2 | Customer / Master Data Onboarding Wizard | **Hawkins, Inc.** / Quest Item Master | `ba-customer-onboarding` | **100%** | Durable `transactions` Saga (`$step.createAb.addressNumber`), optional External Invite gateway |
| 3 | Equipment Inspection & Maintenance WO (CAM) | **Martin Marietta** | `ba-cam-equipment-inspection` | **100%** | `StackBlobStore` + deferred `$step.*` Media Object photo outbox, inline `DocumentViewer` |
| 4 | AP 3-Way Match Exception & Voucher Approval | **Belt Railway, FCL, Cardinal Glass** | `ba-ap-voucher-exceptions` | **100%** | `resources`, split PDF `DocumentViewer`, 3-tier `approvals` + `decisionBar`, Teams Adaptive Card callback |
| 5 | RFID Dock Ship Confirm & ZPL Carton Label | **Hadrian Mfg., Cardinal Glass** | `ba-rfid-ship-confirm` + `ba-checkweigher-spc-monitor` | **100%** | Handheld `rfidBatch` + continuous `gatewayStream` dock-door RFID signal bridge |
| 6 | Plant WO Completion & Checkweigher QA | **AMPI, MacLean-Fogg** | `ignition-wo-completion` + `ba-checkweigher-spc-monitor` | **100%** | OPC-UA quality gate + rolling-window `computeSpcWindowStats` (`signal-stream.ts`) |
| 7 | Supply Chain / Credit Hold Exception Triage | **Fluidmaster, Terillium panels** | `ba-supply-chain-cafeone-triage` + `triage-dashboard` | **100%** | Live `cafeone` `Signal` listener (`subscribeCafeOneInterconnect`), reactive `resources`, `decisionBar` |
| 8 | Lot Expiration & Quality Hold Workbench | **Oracle / Quest INFOCUS** | `ba-lot-qa-disposition` | **100%** | Reactive `F4108` `resources`, split CoA PDF `DocumentViewer`, 2-step QA Saga, `decisionBar` |

---

## Primary Sources

- **Quest Oracle Community (BLUEPRINT 4D & INFOCUS):** Paul Mueller Company (*Cycle Count & Inventory Workflow Automation*, Corey Boettler); Hawkins, Inc. (*How Hawkins, Inc. Leveraged Orchestrations for Automation & Efficiency*); Associated Milk Producers Inc. / AMPI (*Transitioning from DSI to Mobile Apps + Orchestrator*); Hadrian Manufacturing (*Increasing Value of WMS with RFID + E1 Orchestrator*); Cardinal Glass Industries (*Orchestrator Standard Work, Shipment Routes & Carton Automation*); Martin Marietta (*Transforming Equipment Maintenance to Reliability Centered Maintenance*, Hari Bethanaboina); Fluidmaster (*P-050476: Data-Driven Journey with Orchestrator and DAS*); MacLean-Fogg (*Streamlining Production Reporting with Orchestrations*); *Optimizing Item Master Data Flow through JD Edwards Orchestrator*; *Material Receiving, Receipt Routing, and Orchestrations*.
- **Partner & Ecosystem Case Studies:** Belt Railway & Federated Co-operatives Limited (FCL) AP Automation (SCANMAN / BLUEPRINT 4D); Ajinomoto Foods North America & Trophy Foods manufacturing automation; Terillium, GSI, ERP Suites, IT Convergence, Redfaire, and Ephlux Swift customer demos.
- **Oracle JD Edwards & Podcast:** *The JDE Connection* Podcast (Chandra Wobschall & Paul Houtkooper, Ep. 69 *Orchestrator Resources* & Ep. 70 *Building Blocks of Automation*); Oracle LearnJDE Orchestrator, Form Extensions, Watchlists, and UX One documentation.
