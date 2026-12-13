# The Tao of JDE

*From First Screen to System Mastery in Oracle JD Edwards EnterpriseOne*

---

## Preface — How to Read This Guide

This book starts with a reader who has never opened JD Edwards EnterpriseOne and walks them, step by step, to the point where they can read any unfamiliar table, trace any business process from receiving dock to balance sheet, choose the right extension mechanism, and diagnose an ambiguous failure without guessing.

Every part of JD Edwards has a reason it was built that way. Seen from outside, it looks like a wall of cryptic codes (`P4312`, `F41021`, `ZJDE0001`, `AN8`, `MCU`, `R09801`). Seen from inside, it is one of the most coherent, durable transaction machines ever written. The difference between fighting JDE and mastering it is understanding *why* those parts exist and where truth actually lives.

One recurring question runs through every chapter:

> **What has actually happened?**

You will ask it when a warehouse worker receives half a truckload, when a journal entry sits unposted in a batch, when a package moves from Development to Production, and when a REST call times out after two minutes. Learning how to answer that question from evidence inside EnterpriseOne is the definition of mastery.

### Reading Paths by Role

You do not need to read every section on your first pass. Choose the path that fits your work today, then come back for the rest:

| Role | Recommended Path | Goal |
|---|---|---|
| **Operations / End User** | Parts I, II, IV, Appendix C | Understand what your screens do, why statuses matter, and how your work connects to Finance. |
| **Business Analyst / Functional Lead** | Parts I–IV, Part VI (Decision Table & UDOs), Appendices B–C | Trace fields from screen to table, configure without custom code, and design clean workflows. |
| **Developer / Integrator** | Parts I–VII, all Appendices | Read any table cold, build safe AIS/Orchestrator integrations, and handle partial failures honestly. |
| **CNC Administrator** | Parts I, III, V–VII, Appendices B, C, E, F | Connect business transactions to servers, OCM data sources, OMW promotion, security, and logs. |

### Evidence & Release Conventions

EnterpriseOne spans decades of releases and site-specific configurations. To keep documented contracts separate from field observations, specific release- or environment-dependent claims carry inline tags:

- **`[Oracle]`** — Documented in Oracle's official JD Edwards EnterpriseOne 9.2 documentation.
- **`[Observed 9.2.26.2]`** — Empirically verified against a live EnterpriseOne Tools `9.2.26.2` **Pristine (`JPS920`)** demo environment (Pristine holds Oracle's reference demo data and default security, not a customer's customized DV/PY/PD setup; see [Appendix D](#appendix-d--applying-the-tao-engineering-patterns--evidence-register) for the full Evidence Register).
- **`[Helper]`** — Behavior of Oracle's shipped `e1pagehelper.js` or JAS browser shell globals.
- **`[Community]`** — Practitioner experience documented in the JDE community rather than verified in public Oracle manuals.
- **`[Unverified]`** — Release- or site-dependent behavior that you must verify on your own target environment before relying on it.

**Know the two release trains before you start.** Beginners almost always mix these up:
1. **Applications Release** (currently **9.2**) — The ERP business software: tables, interactive programs, reports, and accounting rules. Oracle introduced Applications 9.2 in 2015 under a continuous delivery model, delivering enhancements via updates rather than disruptive major-version re-implementations (`[Oracle]`).
2. **Tools Release** (written `9.2.x.y`, e.g., `9.2.8.3` or `9.2.26.2`) — The underlying runtime engine: the web server (**JAS** — Java Application Server), the REST gateway (**AIS** — Application Interface Services), security, change management (**OMW** — Object Management Workbench), and Orchestrator Studio.

*(Note: Oracle also uses annual calendar-year marketing labels—**Release 24**, **Release 25**, **Release 26**—to package current Applications 9.2 updates and Tools releases together `[Oracle]`. Always check your actual Applications update level and Tools Release number separately; see [Appendix A](#appendix-a--brief-history--release-taxonomy).)*

---

## Part I — The Empty Vessel: What JD Edwards Is and Why It Exists

### 1.1 The Problem an ERP Solves

Imagine a mid-sized manufacturer with three warehouses, two factories, 400 suppliers, and 2,000 customers.

At 8:15 AM, a forklift driver unloads 60 brass valves from a delivery truck. The purchase order was for 100 valves. Five minutes later, a sales rep promises 50 valves to a customer in Chicago. Next Tuesday, the supplier emails an invoice—for 100 valves, at a price 4% higher than agreed.

Without a shared system of record, four people hold four incompatible truths:
- The **buyer** thinks 100 valves are coming at $12.00 each.
- The **receiving dock** knows 60 arrived on pallet 4.
- The **sales rep** thinks 100 are available to sell.
- **Accounts Payable** is looking at a bill for $1,248.00 and has no idea whether to pay it.

An **Enterprise Resource Planning (ERP)** system exists to close the gap between *"the warehouse touched it"* and *"Finance can reconcile it."* Every physical event—receiving stock, consuming raw material on a line, shipping an order—must leave an auditable, balanced financial footprint, and every financial document must trace back to the operational event that justified it.

### 1.2 Opening at the Receiving Dock

Let us trace that exact 100-valve stock purchase from start to finish (assuming formal receiving into an available warehouse location, G/L integration enabled, and no taxes or freight). We will return to this flow throughout the entire book, adding layers as we go. Right now, ignore all program codes and table names—look only at people, documents, and three accounting words every operator should know:

- **Accrual:** A temporary accounting entry recognizing an obligation before the supplier's bill arrives (here, *Received Not Vouchered*: we hold the valves, so we owe for them even without an invoice yet).
- **Voucher:** Accounts Payable's approved internal record of a supplier's invoice, authorizing payment.
- **Posted Balance:** Official General Ledger account totals after Finance's posting job verifies and summarizes pending entries.

```mermaid
flowchart LR
    subgraph Dock["Stage 1: People and Documents (No JDE Codes Yet)"]
        direction LR
        B["Buyer<br/>Creates Purchase Order<br/>100 valves @ $12.00"]
        R["Receiving Clerk<br/>Logs Partial Receipt<br/>60 valves arrived"]
        AP["AP Accountant<br/>Enters Supplier Invoice<br/>Billed: 100 @ $12.48"]
        EX{"3-Way Match<br/>PO vs Receipt vs Invoice"}
        RES["Buyer & Supplier Resolve<br/>Corrected invoice or approved<br/>short-pay for 60 @ $12.00"]
        VCH["AP Creates Voucher<br/>60 @ $12.00 = $720"]
        GL["General Ledger Post<br/>Updates Official Balances<br/>Inventory & AP Liability"]
        PAY["Treasury / AP<br/>Pays Approved Voucher<br/>$720"]

        B -->|"PO #1042"| R
        R -->|"Receipt #1 (60 qty)<br/>40 still open"| EX
        AP -->|"Supplier Invoice"| EX
        EX -->|"Mismatch: +40 qty, +$0.48/ea<br/>Hold & resolve"| RES
        RES -->|"Agreed: 60 @ $12.00"| VCH
        VCH --> GL -->|"Posted Voucher"| PAY
    end
```

Notice what just happened because one system held all three records:
1. When the clerk logged 60 valves, **on-hand inventory** rose by **60**, not 100—and the system prepared an interim accrual (**Received Not Vouchered**) for $720. *(Finance's official account balances will not show that $720 yet—Part IV explains why.)*
2. When the supplier billed for 100 valves at $12.48, Accounts Payable did not have to walk out to the warehouse with a clipboard. The system compared the **Purchase Order** (100 @ $12.00), the **Receipt** (60), and the **Invoice** (100 @ $12.48)—a **three-way match**—and stopped payment until the buyer and supplier resolved the discrepancy (via a corrected invoice or an explicitly approved exception for 60 @ $12.00).
3. The remaining 40 valves stayed cleanly open on the original order, ready for the second truck.

That controlled handoff—from commitment, to physical movement, to exception resolution, to posted ledger balance—is **how JD Edwards is useful**.

### 1.3 What JD Edwards EnterpriseOne Is (and Why It Endures)

**Oracle JD Edwards EnterpriseOne (JDE E1)** is an integrated ERP suite covering Finance, Supply Chain, Manufacturing, Capital Asset Management, Projects, and Human Capital. Founded in Denver in 1977, originally famous for its IBM AS/400 **World** software, re-architected in the 1990s as platform-independent **OneWorld**, and owned by Oracle since 2005, JDE runs thousands of manufacturers, distributors, construction firms, agribusinesses, and energy companies—many of whom have operated on it continuously for 20 to 30+ years (see [Appendix A](#appendix-a--brief-history--release-taxonomy)).

Companies keep JDE for decades for three architectural reasons:
1. **Radical configurability without rewriting code.** Dropdown vocabularies, accounting mappings, order lifecycles, and screen behaviors are driven by metadata tables rather than hardcoded rules.
2. **Separation of concerns.** Business logic, physical database storage, and user interface live in independent layers. The same core ERP survived the jump from green screens to Windows fat clients, to web browsers, to REST APIs, mobile barcode scanners, and plant-floor HMIs.
3. **Auditability and accounting discipline.** JDE treats every inventory change and financial adjustment as an immutable, numbered, traceable document—never a silent overwrite.

### 1.4 The Four Personas Who Run a JDE Shop

Understanding JDE also means understanding the four distinct jobs around it, because each group sees a different slice of the same machine:

- **Operational Users (Warehouse, Plant, Finance, CSR):** Live in daily interactive screens, mobile scanners, or dashboards. They care about speed, accurate counts, clear error messages, and not double-entering data.
- **Business Analysts (BAs) & Functional Leads:** Translate business policy into JDE configuration—setting up processing options, dropdown codes, accounting rules, status ladders, queries, watchlists, and low-code orchestrations.
- **Developers & Integrators:** Build custom reports, business functions, Orchestrator automations, web pages, and integrations to external warehouses, e-commerce sites, banks, and shop-floor PLCs.
- **CNC Administrators (Configurable Network Computing):** Own the servers, environments, databases, security workbench, software updates, and object promotion pipelines that keep the whole enterprise running safely.

> **Koan I:** *The business runs in the warehouse, but it survives in the ledger.*
>
> **Plain meaning:** Physical operations create value, and accounting rules protect it. Every screen in JD Edwards exists to keep those two worlds synchronized without requiring humans to reconcile spreadsheets after the fact.

---

## Part II — The First Screen: Using EnterpriseOne Before Naming Its Parts

Before memorizing a single table name, open EnterpriseOne as a brand-new user. Almost everything mysterious about JDE's architecture reveals itself in five minutes on one screen.

### 2.1 Walking Through Your First Screen: Work With Addresses

When you sign into the EnterpriseOne web client, you land on a **Home Page** (either a classic menu page or a role-based **UX One** landing page—Oracle's pre-built dashboard framework combining alerts, charts, and shortcuts). To open a program, you either click through the **Navigator** menu or type a shortcut into **Fast Path**—a single command box that jumps straight to an application if you know its code or mnemonic (for example, `P01012` for Address Book, or `WSJ` for Work With Submitted Jobs).

Type `P01012` into Fast Path. A screen titled **Work With Addresses** opens:

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ Work With Addresses              [ Find ] [ Select ] [ Add ] [ Close ]       │
│ Form ▾   Row ▾   Report ▾   Tools ▾                             Help → About │
├──────────────────────────────────────────────────────────────────────────────┤
│ Search Type [    ]    Alpha Name [ ACME*                ]                    │
├──────────────────────────────────────────────────────────────────────────────┤
│ [QBE]  Address Number │ Alpha Name            │ Sch Typ │ Tax ID             │
│        [            ] │ [ ACME*             ] │ [     ] │ [                ] │
├───────────────────────┼───────────────────────┼─────────┼────────────────────┤
│  ▶     4242           │ Acme Industrial Supply│ C       │ 84-1234567         │
│        4243           │ Acme Tool & Die       │ V       │ 84-7654321         │
└──────────────────────────────────────────────────────────────────────────────┘
```

Complete one real action: leave **Search Type** blank, type `ACME*` in the **Alpha Name** QBE box, click **Find**, highlight row `4242`, and click **Select** (or double-click). Look closely at five features on this screen—you will see them everywhere in JDE:

1. **The QBE Row (Query By Example):** The blank filter row sitting directly above the table columns. Typing `ACME*` in a text QBE column—or `>4200` in a numeric column like Address Number—filters the grid without writing SQL.
2. **The Grid:** The scrollable result rows below the QBE row. Selecting a row gives context to **Select** and the Row menu.
3. **Row Exits and Form Exits:** In the toolbar, **Row** actions operate on the *currently selected grid row* (e.g., open Customer Master billing details for address `4242`, or view its attachments). **Form** actions operate on the screen as a whole (e.g., open a related inquiry or jump to setup).
4. **Help → About:** Click this on *any* screen in EnterpriseOne. A small dialog tells you three priceless identifiers:
   - **Application:** `P01012` (the interactive program)
   - **Form:** `W01012B` (this specific screen inside `P01012`)
   - **Version:** `ZJDE0001` (which configuration preset is active right now)
5. **Field Help (Item Help):** Click a field (such as **Address Number**) and inspect its help. EnterpriseOne reveals its **Data Dictionary Alias**: `AN8`.

When you clicked **Select** on row `4242`, a second screen opened—**Address Book Revision (`W01012A`)**—showing editable fields for that single record.

Look at the chain you just uncovered without touching a database tool:
- Program **`P01012`** opened Form **`W01012B`** (a search grid that reads/browses records) and Form **`W01012A`** (a revision screen that views or edits one record).
- Both forms are backed by Table **`F0101`** (Address Book Master).
- The "Address Number" field has Data Dictionary alias **`AN8`**, and inside table `F0101` (whose 2-letter table prefix is `AB` for Address Book) that column is named **`ABAN8`**.

Every screen in JD Edwards follows this exact pattern.

### 2.2 Seven Classic Form Types

EnterpriseOne does not invent ad-hoc screen layouts for each module. Nearly every interactive program (`P*`) is assembled from **seven classic Form Types** (alongside newer Power Browse, Power Edit, subforms, portlets, and External Forms in Form Design Aid `[Oracle]`):

| Form Type | Purpose | Typical Pattern | Example |
|---|---|---|---|
| **Find/Browse** | Search and list records in a grid; entry point to an app. | QBE row + grid + **Find** / **Select** / **Add**; browses records rather than editing directly. | `W01012B` (Work With Addresses) |
| **Fix/Inspect** | View, add, or edit **one** record at a time. | Tabs and header fields, no grid; saves on **OK**. | `W01012A` (Address Book Revision) |
| **Header Detail** | Edit a parent header **and** its child line items together. | Top header fields + bottom editable grid (two tables, e.g. `F4201` + `F4211`). | `W4210A` (Sales Order Detail) |
| **Headerless Detail** | Edit multiple related rows that share common key fields in **one** table. | Shared key fields at top + editable grid below. | `W0911A` (Journal Entry), `W4113A` (Inventory Transfers) |
| **Search & Select** | Pop-up lookup ("Visual Assist") launched from a field's magnifying glass. | QBE + grid; selecting a row returns its key back to the caller field. | Choosing a Supplier `AN8` or Item `LITM` |
| **Parent/Child Browse** | Display hierarchical tree data alongside detail rows. | Expandable tree on the left, grid on the right. | Bill of Material (`P3002`), Org Structures |
| **Message** | Confirmation prompt or modal dialog. | Simple text + OK/Cancel buttons. | Delete confirmation dialogs |

### 2.3 Versions and Processing Options

Why did `Help → About` display a **Version** (`ZJDE0001`) alongside the Application (`P01012`)?

In JD Edwards, one program often serves five different departments. **Sales Order Entry (`P4210`)**, for instance, handles standard customer orders, credit memos, direct-ship orders, transfer orders, and quotes. Rather than writing five separate programs, JDE attaches a panel of runtime settings—called **Processing Options** (defined by a **Processing Option Template** object, such as `T4210`)—to each **Version** of `P4210`:
- Version `SO_STD` defaults Order Type to `SO`, checks credit limits, and hides cost columns.
- Version `SO_XFER` defaults Order Type to `ST` (Stock Transfer), skips credit checks, and requires a destination Branch/Plant.
- Version `SO_RETURN` defaults Order Type to `CO` (Credit Order) and requires a reason code.

Same compiled program (`P4210`). Completely different runtime behavior—controlled solely by which **Version** the menu launched.

> **Important Version Rule:** Versions starting with **`ZJDE`** or **`XJDE`** (such as `ZJDE0001` or `XJDE0001`) are **Oracle-shipped template versions**. Contrary to a common myth, `ZJDE` is *not* exclusively interactive and `XJDE` is *not* exclusively batch—for example, `R09801 ZJDE0001` is a standard batch posting version (`[Oracle]`). The real operational rule is simple: **copy Oracle's versions into your own naming convention (e.g., `CUST0001`) for production.** Software updates can overwrite Oracle's shipped versions and silently reset your Processing Options.

### 2.4 User Defined Codes (UDCs)

Look back at the **Search Type** field (`C` for Customer, `V` for Vendor/Supplier) on Work With Addresses. Where does JDE get that allowed list?

From **User Defined Codes (UDCs)**, whose types live in **`F0004`** and whose allowed values live in **`F0005`** (maintained via `P0004A`, `[Oracle]`). Every UDC table is identified by **`System / Record Type`**:
- **`01/ST`** — Address Book Search Types (`C` Customer, `V` Supplier, `E` Employee, `F` Facility)
- **`00/DT`** — Document Types (`OP` Purchase Order, `SO` Sales Order, `PV` Voucher, `JE` Journal Entry, `OV` Purchase Order Receipt)
- **`41/RC`** — Inventory Reason Codes (configured for adjustments/scrap)
- **`42/HC`** — Sales Order Hold Codes (e.g., credit hold, margin hold)
- **`41/L`** — Lot Status Codes (e.g., blank = available, `Q` = quarantine)

Some UDC codes have **Hard Coded = `Y`** (stored in `DRHRDC` `[Oracle]`)—meaning JDE business functions check for that exact value and you should not delete or repurpose it—while others are freely customizable by Business Analysts. UDCs are the first reason companies avoid custom programming: when the business adds a new reason code or customer category, a BA adds a row to `F0005` instead of calling a developer.

### Decoder-Ring Exercise #1

Try decoding these three questions using only Part II (answers below):
1. A user clicks `Help → About` and reads you: *"I'm on `P4312`, form `W4312A`, version `ZJDE0001`."* What are those three parts, and what risk do you spot immediately?
2. An analyst says: *"Add code `DMG` to UDC `41/RC`."* Where does that live and what does it do?
3. Why does `W01012B` have a QBE filter row while `W01012A` does not?

<details>
<summary><strong>Answers — Exercise #1</strong></summary>

1. `P4312` is the interactive program (PO Receipts), `W4312A` is a specific form inside it, and `ZJDE0001` is an Oracle-shipped version. The risk: running production directly on `ZJDE0001` means a future Oracle update can overwrite its Processing Options; copy it to a company-owned version.
2. It adds a new allowed dropdown entry (`DMG`, e.g., Damaged) to table `F0005` under System `41` / Record Type `RC` (registered in `F0004`), making it immediately available for validation without code changes.
3. `W01012A` is a **Fix/Inspect** form (a single-record editor with no grid, so it has no QBE row), whereas `W01012B` is a **Find/Browse** grid form (Search & Select and some detail grids also have QBE rows).

</details>

> **Koan II:** *Behavior lives in the version.*
>
> **Plain meaning:** Two people running the exact same JDE program name can experience completely different defaults, validations, and accounting outcomes. Never troubleshoot an application or report without asking: *"Which version?"*

---

## Part III — The Grammar of the Ledger: Data, Keys, and Screen-to-Storage

Now that you have seen a screen, let us peel back the layers underneath a single displayed field and map the core data model of EnterpriseOne.

### 3.1 Following One Field from Screen to Storage

Before looking at the diagram, meet two building blocks that sit between a screen and a database table:
- **Business View (`V*`):** A declared logical subset of columns from one physical table—or a pre-defined join across multiple tables—that a form or report binds to instead of writing raw SQL.
- **Master Business Function (MBF):** A suite of compiled C Business Functions (`B*`) that guards a major transaction family (such as Sales Orders or Purchase Orders) through an ordered lifecycle—**`BeginDoc` → `EditLine` → `EditDoc` → `EndDoc`** (plus `ClearWorkFile`)—enforcing validations, commitments, and ledger integrity as one coordinated unit.

Now suppose a user enters a quantity in **Purchase Order Entry (`P4310`)**. Here is how the screen binds to storage and where business logic executes:

```mermaid
flowchart TB
    UI["1. Interactive Form (W4310A in P4310)<br/>Version Processing Options (T4310) govern defaults & visibility"]
    BV["2. Form Data Binding: Business View<br/>(e.g., an F4311 view — illustrative: V4311*)<br/>Projects table columns onto form controls"]
    ER["3. Execution Paths (Run on Events / Save)<br/>Form Event Rules → Named Event Rules (N*) /<br/>C Business Functions (B*) & MBF (BeginDoc/EditLine/EditDoc/EndDoc)"]
    DD["Data Dictionary (F9200 / F9210)<br/>Alias: UORG ('Units - Order/Transaction Quantity')<br/>Type, length, display decimals, UDC edit rule, jargon label"]
    DB["4. Physical Table (F4311 — Purchase Order Detail)<br/>2-letter prefix 'PD' + alias 'UORG' = column PDUORG"]

    UI -->|"binds grid/header controls"| BV -->|"reads / writes rows"| DB
    UI -->|"triggers on button / row / OK"| ER -->|"validates & commits via JDB"| DB
    DD -. "governs format, validation & label" .-> UI
    DD -.-> DB
```

Five concepts here turn a casual user into someone who can read any JDE object cold:

1. **The Data Dictionary (`F9200` / `F9210`):** Every field in JDE is defined once as a **Data Dictionary Item** identified by a short alias (`AN8`, `MCU`, `DOCO`, `UORG`, `AEXP`, `TRDJ`). The Data Dictionary stores the field's data type, storage size, implied decimal places, validation rule (such as a UDC table), and display label—including industry-specific **Jargon** overrides (for example, showing "Branch/Plant" in Distribution vs. "Job" in Construction for the exact same `MCU` field).
2. **Table Column Prefixes:** Because the same Data Dictionary alias appears in dozens of tables, JDE prefixes every physical column with a **two-letter table prefix**:
   - `F0101` (Address Book) uses **`AB`** → `ABAN8`, `ABALPH`, `ABAT1`
   - `F4211` (Sales Order Detail) uses **`SD`** → `SDDOCO`, `SDDCTO`, `SDKCOO`, `SDUORG`, `SDMCU`
   - `F4311` (Purchase Order Detail) uses **`PD`** → `PDDOCO`, `PDDCTO`, `PDKCOO`, `PDUORG`, `PDMCU`
   - `F0911` (Account Ledger) uses **`GL`** → `GLDOC`, `GLDCT`, `GLKCO`, `GLMCU`, `GLOBJ`, `GLAA`
   - `F4101` (Item Master) uses **`IM`** → `IMITM`, `IMLITM`, `IMAITM`, `IMDSC1`
   - `F41021` (Item Location) uses **`LI`** → `LIITM`, `LIMCU`, `LILOCN`, `LILOTN`, `LIPQOH`
   Once you know the common aliases and the prefix rule, you can open *any* unfamiliar table in **Data Browser** (EnterpriseOne's built-in read-only table viewer, launched via Fast Path `DATABROWSE`) and read 80% of its columns immediately.
3. **Business Views (`V*`):** Interactive forms, batch reports, and REST Data Services bind to a **Business View** (`V*`)—either a single-table view (such as `V4211A` over `F4211`) or a declared multi-table join view.
4. **Where Business Logic Lives:** EnterpriseOne databases intentionally avoid heavy stored procedures or database foreign-key cascades. Validation, Next Number assignment, inventory commitments, and G/L generation execute inside the **application tier** via Form Event Rules, Named Event Rules (`N*`), C Business Functions (`B*`), and Master Business Functions (with rare, lightweight Table Triggers for auditing or real-time events).
5. **The Cardinal Rule:** **Never write directly to `F*` core transaction tables with raw SQL.** Bypassing the application and MBF layer skips commitments, item ledger entries, next numbers, UDC validations, and G/L balances, silently corrupting the ERP.

### 3.2 The Naming Alphabet (Essentials)

Every JDE object name encodes its **type** (first letter) and its **functional system** (next two digits, `[Oracle]`):

- **`P`** — Interactive Program (`P4310` Purchase Order Entry)
- **`W`** — Interactive Form inside a program (`W4310A`)
- **`F`** — Physical Database Table ("File", e.g., `F4311` Purchase Order Detail)
- **`V`** — Business View (`V4211A`)
- **`R`** — Batch Application / Report / **UBE** (Universal Batch Engine, e.g., `R09801` General Ledger Post; Table Conversions also run as batch objects, conventionally `R89*`)
- **`B`** — C Business Function (`B4200310`)
- **`N`** — Named Event Rule (`N4200790`)
- **`D`** — Data Structure (parameter contract for forms, reports, and business functions)
- **`T`** — Processing Option Template (`T4210`, defining the PO tabs for `P4210` versions)
- **`GT`** — Generic Text / Media Object Data Structure (`GT4201`, tied to `F00165`)

The two digits after the prefix tell you the module: `01` Address Book, `03B` Accounts Receivable, `04` Accounts Payable, `09` General Accounting, `12`/`13`/`17` Capital Asset Management, `31`/`34`/`37`/`48` Manufacturing & Planning, `40` Inventory/OP Base Rules, `41` Inventory, `42` Sales, `43` Procurement, `46` Warehouse Management, `47` EDI, `49` Transportation, `51`/`52` Job Cost & Contract Billing, `95`/`98` Security & Tools—and **`55–59`**, universally reserved by Oracle for **customer-created objects** (`F55*`, `P55*`, `R55*`) so Oracle updates never overwrite them. *(Full Prefix and System Code Reference: [Appendix B](#appendix-b--object-prefixes-system-codes--one-page-cheat-sheet).)*

### 3.3 The Four Pillars of EnterpriseOne Data

Nearly every transaction in JDE snaps into four interlocking hubs:

```mermaid
flowchart TB
    subgraph Who["1. Everyone Is an Address"]
        F0101["F0101 Address Book<br/>Key: AN8 (Search Type AT1 is an attribute)"]
        F03012["F03012 Customer Master"]
        F0401["F0401 Supplier Master"]
        F0092["F0092 User Profile (USER → AN8)"]
        F0101 --> F03012
        F0101 --> F0401
        F0101 --> F0092
    end

    subgraph Org["2. Org & Chart of Accounts"]
        F0010["F0010 Company (CO)"]
        F0006["F0006 Business Unit / Branch Plant (MCU)"]
        F0901["F0901 Account Master<br/>MCU . OBJ . SUB (Key: AID)"]
        F0010 --> F0006 --> F0901
    end

    subgraph What["3. Items in Three Layers"]
        F4101["F4101 Item Master<br/>ITM (short) / LITM (2nd) / AITM (3rd)"]
        F4102["F4102 Item Branch<br/>ITM + MCU (plant rules & costs)"]
        F41021["F41021 Item Location<br/>ITM + MCU + LOCN + LOTN (PQOH)"]
        F4101 --> F4102 --> F41021
    end

    subgraph Docs["4. Document Identity & Table Keys"]
        DOC["Document Triple: Company + Number + Type<br/>Sales Line (F4211): KCOO + DOCO + DCTO + LNID<br/>PO Line (F4311): + SFXO (Suffix)<br/>G/L Line (F0911): DCT + DOC + KCO + DGJ + JELN + LT + EXTL"]
        F0002["F0002 / F00021 Next Numbers"]
        F00165["F00165 Media Objects (GT*)<br/>Attachment Records & Text"]
        F0002 -. "assigns sequential numbers" .-> DOC
        F00165 -. "attaches via key" .-> DOC
    end

    Who --> Docs
    Org --> Docs
    What --> Docs
```

Let us examine each pillar closely:

1. **Everyone Is an Address (`F0101`):** Customers, suppliers, employees, carriers, plants, and even EnterpriseOne login users (linked through `P0092`/`F0092`) all begin as a single Address Book record keyed by **`AN8`** (Address Number). Search Type (`AT1`, UDC `01/ST`) is an attribute distinguishing them, and role-specific extensions attach cleanly without duplicating identity: Customer Master (`P03013`/`F03012`, credit limits and payment terms) and Supplier Master (`P04012`/`F0401`, tax and remittance terms).
2. **Organization & Chart of Accounts (`F0010` → `F0006` → `F0901`):**
   - **Company (`F0010`, `CO`):** A legal reporting entity with its own base currency and fiscal date pattern (e.g., `00001`).
   - **Business Unit (`F0006`, `MCU`):** A cost center, department, job, warehouse, or **Branch/Plant** belonging to a Company. A Branch/Plant is simply a Business Unit configured to hold inventory and supply-chain constants (`F41001`).
   - **Account (`F0901`):** Identified to humans as **`BusinessUnit.Object.Subsidiary`** (e.g., `30.1210.001` for Warehouse 30's Raw Material Inventory) and internally by a unique 8-character **Account ID (`AID`)**.
   - **Ledger Types (`LT`, UDC `09/LT`):** Separate parallel books within the same accounts—most critically **`AA`** (Actual Amounts), **`BA`** (Budget Amounts), and **`AU`** (Actual Units).
3. **Items in Three Layers (`F4101` → `F4102` → `F41021`):**
   - **`F4101` (Item Master):** Global definition of a product across the whole company. Every item has three identifiers: **`ITM`** (internal numeric Short Item Number used in joins), **`LITM`** (alphanumeric 2nd Item Number humans actually type, e.g., `VALVE-BR-2IN`), and **`AITM`** (3rd/Catalog Item Number).
   - **`F4102` (Item Branch):** Plant-specific rules for that item in a given `MCU`—stocking type, buyer/planner, reorder point, lead time, and costing method. An item cannot be transacted in Branch/Plant `30` until it exists in `F4102` for `MCU = 30`.
   - **`F41021` (Item Location):** Physical balances by `ITM + MCU + LOCN` (bin/location) `+ LOTN` (lot/serial)—holding Quantity On Hand (`PQOH`), **Soft Committed (`PCOM`)** (stock tentatively promised to an order), and **Hard Committed (`HCOM`)** (stock locked to a specific bin/lot for picking).
4. **Document Identity, Composite Keys & Next Numbers (`F0002`/`F00021`):**
   Transactional documents across EnterpriseOne share a common **Document Triple**—**Company + Document Number + Document Type** (`UDC 00/DT`)—extended by each table's full composite primary key (`[Oracle]` — *Composite Keys List*):
   - **Sales Order Detail (`F4211`):** `KCOO` (Order Company) + `DOCO` (Order Number) + `DCTO` (Order Type, e.g., `SO`) + `LNID` (Line Number, stored with 3 implied decimals so line `1.000` sits at `1000`).
   - **Purchase Order Detail (`F4311`):** Adds **`SFXO` (Order Suffix)** to `KCOO + DOCO + DCTO + LNID` (supporting partial splits and pay items).
   - **Account Ledger (`F0911`):** `DCT` (Document Type) + `DOC` (Document Number) + `KCO` (Document Company) + **`DGJ` (G/L Date)** + **`JELN` (Journal Entry Line)** + **`LT` (Ledger Type)** + **`EXTL` (Line Extension Code)**.
   - **Next Numbers (`F0002` automatic / `F00021` by Company & Fiscal Year):** Atomically issue the next sequential document number, batch number, or `AN8`. Because JDE issues a brand-new Next Number on every new submission, **re-sending an unconfirmed create request does not overwrite the first document—it can create a duplicate.**
   - **Media Objects (`F00165`):** Stores attachment metadata records and text notes tied to a key via a Media Object Data Structure (`GT4201`, `GT0411`, `GT4108`, `GT1201`), while attached binary files (PDFs, photos) reside in a configured Media Object Queue or database storage (`[Oracle]`).

### 3.4 The Five Data Quirks — See / Store / Wire

Newcomers—and experienced web developers—get burned when they assume screen display, database storage, and REST wire payloads use the same formatting. They do not. Here is how the five classic JDE quirks behave across all three layers:

| Quirk | What the User Sees (Screen) | How JDE Stores It (Database `F*`) | What AIS Sends on the Wire | Practical Rule |
|---|---|---|---|---|
| **1. Right-justified blank-padded strings** | `30` or `05` | Fixed-width right-justified with leading **spaces**: `"          30"` (`MCU`, 12 chars), `"        05"` (`F0005.KY`, 10 chars). *Note: `"00030"` would be a different Business Unit than `"          30"`!* | DataBrowse returns the exact blank-padded string: `"F41021_MCU": "          30"` (`[Observed 9.2.26.2]`). Auto-justification in Data Service filters vs. Form Service differs and should be verified (`[Unverified]`). | Trim for display; never coerce `MCU` or UDC keys to numbers; verify filter padding on your target AIS build. |
| **2. Zero-padded string keys vs. numeric keys** | `00001` (Company), `00014201` (`AID`), `4242` (`AN8`) | **Character keys** (`CO`, `KCOO`, `AID`, `LOTN`) genuinely preserve leading zeros. **Numeric keys** (`AN8`, `DOCO`) are numeric columns with no leading zeros in SQL. | Character keys serialize as strings; numeric keys may appear as JSON numbers or strings depending on endpoint/orchestration. | Preserve the exact type each endpoint expects—keep zero-padded character keys strictly as strings, and avoid lossy numeric formatting on IDs in client code. |
| **3. JDE Julian Dates (`CYYDDD`)** | `05/31/2017` or `2017-05-31` (per user profile `dateFormat`) | 6-digit integer `CYYDDD`: `C=0` for 1900s, `C=1` for 2000s; `117151` = May 31, 2017 (day 151 of 2017) (`[Oracle]`). | Usually formatted calendar strings per user profile/orchestration (e.g., `"2017-05-31"` `[Observed 9.2.26.2]`), though raw DataBrowse or custom outputs may expose Julian integers. | Know `CYYDDD` when reading tables or writing BI/SQL; inspect your actual AIS output format before parsing. |
| **4. Implied decimals** | `1,050.50` (`AEXP`) or `1.000` (`LNID`) | Stored as scaled integers without a decimal point (`105050` for 2 implied decimals; `1000` for 3 implied decimals) per Data Dictionary (`[Oracle]`). | AIS endpoints format decimals according to Data Dictionary / service settings (`[Unverified]` per field—confirm with a non-zero decimal sample on your endpoint rather than guessing from an integer like `1000`). | Never multiply or divide an AIS number blindly—verify whether the endpoint returns formatted or raw scaled values. |
| **5. Blank vs. Zero** | Blank cell vs. `0` | Empty character fields conventionally represent blank as space(s) rather than SQL `NULL` (exact SQL storage depends on DBMS/column). | Live DataBrowse returned single-space `" "` for empty `F41021_LOCN` and `F41021_LOTN` (`[Observed 9.2.26.2]`); zero quantities return `0`. | In cycle counts (`P4141`/`P41240`) and adjustments, **`0` is a real physical count** ("the bin is empty"), completely distinct from "not counted yet." Never coerce blank to `0`. |

### Decoder-Ring Exercise #2

Decode these four real JDE identifiers cold (answers below):
1. Column `SDKCOO` in `F4211`
2. Column `LIPQOH` in `F41021`
3. Database value `126032` in column `GLDGJ` (G/L Date)
4. Why can an item exist in `F4101` and still fail with an error when a user tries to receive it into Branch/Plant `30`?

<details>
<summary><strong>Answers — Exercise #2</strong></summary>

1. `SD` = Sales Order Detail (`F4211`) prefix + `KCOO` = Order Company (key company). Together: the Order Company of a sales order line.
2. `LI` = Item Location (`F41021`) prefix + `PQOH` = Primary Quantity On Hand. Together: on-hand stock at a specific Branch/Plant, Location, and Lot.
3. `1` (2000s) + `26` (2026) + `032` (32nd day of the year) = **February 1, 2026**.
4. Because `F4101` is only the global Item Master. Branch/Plant `30` requires an **Item Branch (`F4102`)** record (and location setup) before transactions can post inventory there.

</details>

> **Koan III:** *Everyone is an address, and the form is the API.*
>
> **Plain meaning:** `F0101` unifies every human and legal entity, and JDE's interactive applications and Master Business Functions own the integrity of every table. Read tables freely, but let JDE's programs and business functions do the writing.

---

## Part IV — The River of Transactions: Business Flows, Status Ladders, and Posting

Now we return to our receiving dock—and bridge the gap between physical operations and Financial reconciliation.

### 4.1 Procure-to-Pay: From Purchase Order to Balanced Ledger

Let us upgrade our Stage 1 swimlane to **Stage 2**, adding the exact EnterpriseOne programs, tables, and *which step creates each accounting entry* (continuing our clean stock-receipt example: formal receiving into an available location, G/L integration enabled, no taxes or variances after the invoice mismatch is resolved, `[Oracle]` — *Three-Way Voucher Match*):

```mermaid
flowchart LR
    subgraph P2P["Stage 2: Procure-to-Pay (Exact Programs, Tables & Posting Steps)"]
        direction LR
        PO["1. PO Entry (P4310)<br/>F4301 Header + F4311 Detail<br/>Open: 100 @ $12.00<br/>No G/L entry yet"]
        REC["2. PO Receipts (P4312)<br/>60 of 100 arrived → F43121<br/>F41021 (+60 on-hand), F4111<br/>F4311: UOPN=40, UREC=60<br/>Unposted Batch 'O' (F0011/F0911):<br/>Dr Inventory $720 / Cr RNV $720"]
        POSTO["3. G/L Post (R09801)<br/>Posts Batch 'O' → F0902<br/>GLPOST='P' • F0011='D'"]
        VM["4. Voucher Match (P4314)<br/>After mismatch resolved to 60 @ $12:<br/>Creates F0411 Voucher ($720)<br/>Unposted Batch 'V' (F0011/F0911):<br/>Dr RNV $720 (distribution)"]
        POSTV["5. G/L Post (R09801)<br/>Posts Batch 'V' → F0902 &<br/>auto-generates PC A/P Trade Cr $720!<br/>RNV clears to $0"]
        PAY["6. Payment (P04571) → R09801<br/>F0413/F0414 Batch 'K':<br/>Dr AP Trade $720 / Cr Cash $720"]

        PO --> REC --> POSTO --> VM --> POSTV --> PAY
    end
```

Look closely at **who creates what**—this single distinction eliminates years of accounting confusion in JDE:
- **Step 2 (`P4312` PO Receipts):** Updates on-hand inventory (`F41021.PQOH` +60), writes the permanent Item Ledger movement (`F4111`, document type `OV`), updates the existing `F4311` line (`UOPN = 40`, `UREC = 60`), creates the receiver row in **`F43121`** (Purchase Order Receiver File), and writes an unposted **Batch Type `O`** entry in `F0911` (Debit Inventory $720, Credit Received Not Vouchered $720).
- **Step 4 (`P4314` Voucher Match):** Once the buyer and supplier resolve the 100-valve/$12.48 invoice discrepancy down to 60 @ $12.00, `P4314` creates the AP voucher in **`F0411`** and writes the **Batch Type `V`** G/L distribution in `F0911` (**Debit RNV $720**). Notice what is *not* in `F0911` yet: the **Credit to AP Trade**.
- **Step 5 (`R09801` General Ledger Post):** When `R09801` posts Batch `V`, it automatically generates the balancing **AP Trade Credit ($720)** using Financial AAI **`PC`**, posts both sides into **`F0902` (Account Balances)**, and clears the RNV accrual back to $0.

### 4.2 Order Activity Rules (`F40203`) and Line Types (`F40205`)

How did JDE know which step comes next on a Purchase Order or Sales Order?

Through **Order Activity Rules (`F40203`, System `40`)**. Every order line in `F4311` (Purchasing) or `F4211` (Sales) carries two status codes:
- **`LTTR` (Last Status):** The step this line just completed.
- **`NXTR` (Next Status):** The step allowed next.

Consider Oracle's standard **Sales Order** activity ladder (`Order Type SO`, `Line Type S`, `[Oracle]` — *Sales Order Management Implementation Guide*):

```mermaid
flowchart LR
    S520["LTTR 520 → NXTR 540<br/>Order Entered (P4210)<br/>Next: Print Pick Slip"]
    S540["LTTR 540 → NXTR 560<br/>Pick Slip Printed (R42520)<br/>Next: Ship Confirm"]
    S560["LTTR 560 → NXTR 580<br/>Ship Confirmed (P4205)<br/>Next: Print Invoices"]
    S580["LTTR 580 → NXTR 620<br/>Invoiced (R42565)<br/>Next: Sales Update"]
    S999["LTTR 620 → NXTR 999<br/>Sales Update Done (R42800)<br/>Order Closed"]

    S520 --> S540 --> S560 --> S580 --> S999
```

Programs literally query for lines whose `NXTR` matches their configured processing option. And if an order is placed on **Hold** (recorded in `F4201.HOLD` and tracked in **`F4209` Held Orders**, released via `P42070` or `P43070` for purchasing budget holds), configured hold rules block processing at whichever downstream step (pick, ship, or invoice) is set to honor that hold code.

Alongside status rules sit **Line Types (`F40205`, System `40`)**, which control what a line *interfaces with*:
- **`S` (Stock Item):** Interfaces with **Inventory** (`F41021`/`F4111`) AND the **General Ledger** (`F0911`) AND **AR/AP**.
- **`N` (Non-Stock):** Skips inventory balances, posts directly to an expense/revenue G/L account (ideal for services or billable freight charges).
- **`J` (Job / Direct G/L):** Charges a G/L account directly with no Item Master required.
- **`T` (Text Line):** Pure descriptive comment on the order; touches neither inventory nor accounting.

### 4.3 Automatic Accounting Instructions (`F0012` & `F4095`)

Warehouse clerks never type General Ledger account numbers when receiving a pallet or shipping a box. **Automatic Accounting Instructions (AAIs)** resolve operational transactions into **`BusinessUnit.Object.Subsidiary`** accounts automatically (with **Company** serving as a lookup key on the AAI table rather than a segment of the account string `[Oracle]`):
- **Financial AAIs (`F0012`, `P0012`):** Used by General Accounting, AP, and AR—for example, **`PC`** (AP Trade), **`RC`** (AR Trade), **`GLG1`–`GLG13`** (financial statement account ranges), and specifically **`GLG4`** (Retained Earnings, used during Annual Close `R098201` `[Oracle]`).
- **Distribution & Manufacturing AAIs — DMAAIs (`F4095`, `P40950`):** Keyed by **AAI Table Number + Company + Document Type + G/L Class Code** (e.g., `4310` Inventory, `4320` Received Not Vouchered, `4220` Cost of Goods Sold, `4230` Revenue, `4240` Inventory relief).

When a transaction fails with an *"AAI Not Found"* error, it almost always means a new Company, Document Type, or Item G/L Class Code combination is missing a row in `F0012` or `F4095`.

### 4.4 Batches and General Ledger Posting: Why "Unposted" Means "Not in Balances Yet"

Here is one of the most important mental models in all of JD Edwards—and a frequent source of confusion for people coming from simpler accounting tools.

Trace a manual **Journal Entry (`P0911`)**—say, accruing $5,000 of electricity expense (`[Oracle]` — *Defaults P0911* & *General Ledger Post Report*):
1. You enter a debit and credit in `P0911` and click **OK**.
2. EnterpriseOne assigns a **Batch Number (`ICU`)** via Next Numbers, creates a header row in **`F0011` (Batch Control Records)** with **Batch Type `G`** (General Accounting) and status `Pending` or `Approved`, and inserts the debit and credit rows into **`F0911` (Account Ledger)** with **Posted Code (`GLPOST`) = blank** (unposted).
3. **Stop and check the Trial Balance (`P09210A`) right now.** Is that $5,000 in the account balance yet? **No.** Financial statements read **`F0902` (Account Balances)**—and `F0902` has not been touched.
4. Now someone (or a scheduled job) runs the batch program **`R09801` (General Ledger Post)**:
   - `R09801` verifies the batch is approved, confirms debits equal credits (and generates intercompany balancing entries or AP/AR trade offsets like `PC`/`RC` as required),
   - adds the amounts into the right fiscal period buckets of **`F0902` (Account Balances)**,
   - stamps `GLPOST = "P"` on every line in **`F0911`**, and
   - updates the batch header status in **`F0011`** to **`D` (Posted)**.

Every subledger feeds this exact same funnel—distinguished by **Batch Type** (in `F0011`) and **Document Type** (in `F0911`):
- **`G`** — General Accounting journal entries (`JE`) and certain inventory/COGS entries
- **`V`** — Accounts Payable vouchers (`PV`)
- **`K`** — AP Automatic Payments (`PK`)
- **`IB`** — Customer Invoices / Sales Billing (`RI`)
- **`RB`** — AR Cash Receipts (`RC`)
- **`O`** — Purchase Order Receipts (`OV`)
- **`N`** — Inventory Issues/Transfers/Adjustments (`II`, `IT`, `IA`)

Monitoring unposted batches in `F0011` is a daily month-end ritual in every JDE Finance team: unposted entries exist in `F0911` detail, but until `R09801` finishes, they are invisible to `F0902` balances.

### 4.5 The Mirror Flow: Order-to-Cash & Sales Update (`R42800`)

Now transfer the exact same model to **Order-to-Cash** (`[Oracle]` — *Understanding Sales Update Reports*):
1. **Sales Order Entry (`P4210`)** writes `F4201` (Header) and `F4211` (Detail) and soft-commits stock in `F41021` (`PCOM`).
2. **Ship Confirmation (`P4205`)** confirms shipped quantities and advances `NXTR`. **Classic JDE Trap:** Whether on-hand inventory (`F41021.PQOH`) and Item Ledger (`F4111`) are relieved right here at `P4205` *or* deferred until **Sales Update (`R42800`)** depends on whether the Order Activity Rule (`F40203`) for Ship Confirmation has its **Ledger** flag turned on! Always check `F40203` before blaming `P4205` for unchanged on-hand stock.
3. **Print Invoices (`R42565`)** assigns invoice numbers and prints/transmits customer invoices.
4. **Sales Update (`R42800`)**—the pivotal batch engine of Order-to-Cash—creates customer open receivable records in **`F03B11`** (Customer Ledger), generates unposted `F0911` entries for Revenue, COGS, and Inventory (via DMAAIs `4220`/`4230`/`4240`—either in an **`IB`** billing batch or splitting Inventory/COGS into a separate **`G`** batch depending on Processing Options), relieves inventory if not already relieved at `P4205`, updates sales history, and moves order lines to closed (`999`).
5. **General Ledger Post (`R09801`)** posts the `IB` (and `G`, if split) batches into `F0902`, automatically creating the **AR Trade** offset using Financial AAI **`RC`**.
6. **Standard Receipts Entry (`P03B102`)** records customer payment (`F03B13`/`F03B14`), generating an `RB` batch posted by `R09801`.

### 4.6 Reconciling Our Receiving Dock Example

Reproduce the full reconciliation of our 100-valve purchase at every checkpoint. This is how Finance and Operations answer *"What has actually happened?"* together:

| Checkpoint | `F4311` (PO Detail) | `F43121` (PO Receiver) | `F41021` / `F4111` (Stock) | `F0911` / `F0011` (Ledger Detail) | `F0902` (Official Balances) |
|---|---|---|---|---|---|
| **After `P4310` (PO Entry)** | `UOPN = 100`, `UREC = 0` | No rows | Unchanged | No rows | Unchanged |
| **After `P4312` (Receive 60)** | `UOPN = 40`, `UREC = 60` | 1 row: 60 qty open to voucher | `PQOH` +60; `F4111` +60 (`OV`) | Batch `O` (Unposted): Dr Inv $720 / Cr RNV $720 | **Still unchanged!** |
| **After `R09801` (Post `O`)** | `UOPN = 40`, `UREC = 60` | 60 qty open to voucher | `PQOH` +60 | Batch `O` (`POST = 'P'`, `F0011 = 'D'`) | **Inventory +$720; RNV -$720 (Cr)** |
| **After `P4314` (Match 60) + `R09801` (Post `V`)** | `UOPN = 40`, `UREC = 60` | Matched (`MATC` updated); 0 open to voucher | `PQOH` +60 | Batch `V` (`POST = 'P'`): Dr RNV $720 / Cr AP Trade (`PC`) $720 | **Inventory +$720; RNV $0; AP Trade -$720 (Cr)** |

Oracle even provides a first-party reconciliation report for that exact RNV balance: **`R43450` (Received Not Vouchered Report)** compares open receipts in `F43121` against the RNV G/L account balance (`[Oracle]` — *Procurement Management Implementation Guide*).

### 4.7 UBEs — The Batch Half of EnterpriseOne

Interactive screens (`P*`) are only half of JDE. Heavy-lifting work—Sales Update (`R42800`), G/L Post (`R09801`), Invoice Printing (`R42565`), MRP Regeneration (`R3483`), and Financial Integrity Reports—runs as **UBEs (Universal Batch Engine jobs, `R*`)** on the Enterprise Server.

Every UBE version adds two controls that interactive applications do not have:
- **Data Selection:** The `WHERE` clause deciding which rows the batch job processes (e.g., *Company = `00001` AND Next Status = `620`*).
- **Data Sequencing:** The `ORDER BY` and level-break grouping (e.g., sort by Customer then Order Number, totaling at each break).

Submitted jobs wait in **Job Queues** and are monitored via Fast Path **`WSJ`** (Work With Submitted Jobs), backed by **`F986110` (Job Control Status Master)** where `JCJOBSTS` tracks job state (`S` In Queue, `W` Waiting, `H` Hold, `P` Processing, `D` Done, `E` Error `[Oracle]`). Errors and operational notifications route to the **Work Center** (`P012501` — EnterpriseOne's internal inbox for batch/workflow errors and alerts).

**Integrity Reports** are Finance and Operations' built-in stethoscope:
- **`R007031`** — *Batches Out of Balance* (checks `F0011` / `F0911`)
- **`R41544`** — *Item Balance / Ledger Integrity* (compares `F41021` on-hand balances against `F4111` Item Ledger movements `[Oracle]`)
- **`R41543`** — *Item Ledger / Account Integrity* (compares `F4111` Item Ledger against `F0911` Account Ledger `[Oracle]`)

### 4.8 Short Maps to Adjacent Operational Domains

Once you grasp P2P, O2C, Inventory, and G/L, every other EnterpriseOne suite uses the same building blocks:
- **Manufacturing (`30`/`31`/`37`/`48`):** Work Order Master (`P48013`/`F4801`), Parts List (`F3111`), Routing (`F3112`), Material Issue (`P31113`), Work Order Completions (`P31114`), Quality Test Results (`P3711`), and Manufacturing Accounting (`R31802A` → `F0911` → `R09801`).
- **Planning / MRP (`34`):** Forecasts (`F3460`), Master Production Schedule / MRP (`R3482`/`R3483`), Action Messages (`F3411`) driving new Work Orders and Purchase Orders.
- **Advanced Warehouse (`46`):** Putaway, picking, and replenishment requests (`F4600`) and suggestions (`F4611`) layered on top of Inventory (`41`).
- **Capital Asset Management (`12`/`13`/`17`):** Equipment/Asset Master (`P1201`/`F1201`), Meter Readings (`P12120`), Location Transfer (`P12115`), Preventive Maintenance (`F1207`), and Equipment Work Orders (`P13714`/`F4801`).

### Check-Yourself Exercise #3

1. A warehouse clerk confirms a PO receipt in `P4312`, and `F41021` immediately shows +60 on hand. Ten minutes later, Finance runs a Trial Balance (`F0902`) and says *"Your inventory balance didn't move!"* What evidence distinguishes an unposted batch from a Line Type or AAI configuration error?
2. On a Sales Order, why would Line 1 (a brass valve) require a warehouse pick slip while Line 2 (a billable `"Freight & Handling"` charge) skips the warehouse and goes straight to invoicing?

<details>
<summary><strong>Answers — Exercise #3</strong></summary>

1. Check **`F0011`** and **`F0911`** for the receipt's `O` batch. If a balanced `O` batch exists in `F0911` with `GLPOST` blank, it is simply **unposted** (waiting for `R09801` to update `F0902`). If the batch status in `F0011` is in Error (and Work Center lists an AAI failure), `F4095` DMAAIs are missing; if no `O` batch was created at all, check whether the PO line's **Line Type (`F40205`)** has G/L interface enabled.
2. Different **Line Types (`F40205`)** and **Order Activity Rules (`F40203`)**: Line 1 uses Stock (`S`), which routes through inventory pick/ship statuses, whereas Line 2 uses a billable **Non-Stock (`N`)** (or configured freight) line type that bypasses inventory steps and advances directly toward invoicing and revenue/freight G/L posting.

</details>

> **Koan IV:** *The status code is the workflow, and nothing is posted until it is posted.*
>
> **Plain meaning:** `LTTR`/`NXTR` tell you where an order stands in operations, and `F0011`/`GLPOST` tell you whether Finance's balances reflect it yet. Never read a summary balance without checking what is still sitting unposted in the river upstream.

---

## Part V — The Machine Beneath: CNC, Environments, OMW, and Security

Until now, we looked at *what* JDE does for a business. Now we open the hood to see *where* every click, calculation, and table lives—and how teams safely promote changes from Development to Production without breaking live operations.

### 5.1 Configurable Network Computing (CNC)

In the mid-1990s, JD Edwards faced an existential shift: customers were moving off IBM AS/400 minicomputers onto Windows, UNIX, Linux, Oracle Database, SQL Server, and DB2. Instead of rewriting the ERP for every operating system and database vendor, JDE invented **Configurable Network Computing (CNC)**.

CNC's core idea is simple: **programs never hardcode where they run or where their tables live.** A virtual routing layer decides at runtime which server executes a business function and which database holds table `F4211`. That indirection is why an enterprise can move from on-premises Windows to Linux on cloud infrastructure without rewriting `P4210`.

### 5.2 The Common Server Tiers

A typical modern EnterpriseOne deployment is composed of five common server tiers, all administered centrally through **Server Manager** (a web console CNC admins use to configure `jas.ini`/`jde.ini`/`rest.ini`, deploy Tools Releases, inspect runtime metrics, and tail logs):

```mermaid
flowchart LR
    Browser["Web Browser<br/>(E1 Web Client / UX One / Classic Page)"]
    Edge["Mobile Scanners, Plant HMIs,<br/>External Apps & IoT"]

    subgraph WebTier["Presentation & Integration Layer"]
        JAS["HTML / JAS Server<br/>(WebLogic / WebSphere)<br/>Renders forms & manages sessions"]
        AIS["AIS Server<br/>JSON/REST Gateway &<br/>Orchestrator Studio"]
    end

    subgraph LogicTier["Execution Layer"]
        ENT["Enterprise Server<br/>Call Object Kernels (BSFNs)<br/>Batch Kernels (UBE Queues)<br/>Security Kernel • JDENet"]
    end

    subgraph DataTier["Storage & Administration"]
        DB["Database Server(s)<br/>(Oracle / SQL Server / DB2)<br/>Business, Control, System, Specs"]
        DEP["Deployment Server<br/>Master source, specs,<br/>ESUs & Package Builds"]
    end

    Browser -->|"HTTPS"| JAS
    Edge -->|"HTTPS /jderest/*"| AIS
    AIS <-->|"Session / Form / Data calls"| JAS
    JAS <-->|"JDENet (internal E1 RPC)"| ENT
    ENT <-->|"SQL / JDB"| DB
    DEP -. "Builds & deploys packages" .-> ENT
    DEP -. "Deploys web specs" .-> JAS
```

*(Here **JDENet** is EnterpriseOne's internal network middleware protocol carrying requests between JAS and Enterprise Server kernels. Note that "five tiers" is a practical teaching map, not a rigid Oracle topology limit: larger installations commonly split the Enterprise Server into dedicated **Logic** and **Batch** servers, and add specialized tiers such as a **BSSV Server** for SOAP web services, a **Transaction Server** for Real-Time Events, or a **BI Publisher** server for formatted document output.)*

### 5.3 Tracing One Sign-In: Environments, Path Codes, and OCM

What actually happens when a user signs into **`JPD920`** (Production) instead of **`JDV920`** (Development)?

Three CNC concepts wire that sign-in together (`[Oracle]` — *Understanding Environments*):

1. **Path Code** (e.g., `DV920`, `PY920`, `PD920`, `PS920`): A named set of application code and object specifications—the *software*. `DV920` holds Development code; `PY920` holds Prototype/Test; `PD920` holds Production; `PS920` holds Oracle's untouched Pristine reference copy. *(These names are standard conventions; organizations can define their own.)*
2. **Environment** (e.g., `JDV920`, `JPY920`, `JPD920`): A login target that pairs **one Path Code** with a set of **Data Sources** (databases). Two environments can share the exact same Path Code (identical code) while pointing at completely different Business Data and Control databases—for example, a Training environment running `PD920` code against an isolated sandbox database.
3. **Object Configuration Manager (`OCM`, `F986101`):** EnterpriseOne's internal routing table. Every time a program calls a Business Function or queries an `F*` table, OCM looks up `(Environment, User/Role, Object)` and routes the call to the right **Enterprise Server** or **Data Source**.

OCM maps EnterpriseOne's tables across several required **Data Source types** (`[Oracle]` — *Required Data Source Types*, including Server Map and Local). Here are the **seven you will meet first**—explaining why two `F*` tables you query in the same session can physically live in different databases or schemas (always inspect your site's actual OCM mappings):

| Data Source Type | Typical Role | Example Tables |
|---|---|---|
| **Business Data** | Environment-specific operational transactions & masters | `F0101`, `F41021`, `F4211`, `F4311`, `F0911`, `F0902` |
| **Control Tables** | Environment-specific configuration rules & numbering | `F0005` (UDCs), `F0002` (Next Numbers), `F0010` (Companies), `F0012` (AAIs), `F4095` (DMAAIs) |
| **System** | Global user profiles, security, environments, and OCM maps | `F0092` (Users), `F0094`/`F00941` (Environments), `F00950` (Security), `F986101` (OCM) |
| **Central Objects** | Path-code-specific object specifications (forms, tables, reports, ER) | `F98710`–`F98761` spec tables per Path Code (`DV920`, `PY920`, `PD920`) |
| **Versions** | Interactive & batch version definitions and Processing Option text | `F983051` (Versions List), `F98306` (PO Text) |
| **Object Librarian** | Master inventory of all E1 objects & OMW check-out tokens | `F9860`, `F9861` |
| **Data Dictionary** | Shared Data Dictionary items, edit rules, and glossary/error text | `F9200`, `F9210`, `F9202` |

### 5.4 How Change Moves Through JDE: Traditional OMW vs. UDO Promotion

Changes in EnterpriseOne travel down **two parallel promotion tracks**, depending on whether you changed compiled code/tables or web-authored User Defined Objects:

#### Track A — Classic Objects (Tables, Forms, Reports, BSFNs)
1. **Authoring on a Development (Fat) Client:** Developers use Oracle's native Design Aids—**Table Design Aid (TDA)**, **Business View Design Aid (BVDA)**, **Form Design Aid (FDA)**, and **Report Design Aid (RDA)**—to create or modify `F*`, `V*`, `P*`, `R*`, `B*`, `N*`, `D*`, and `T*` objects inside an **OMW (Object Management Workbench)** project.
2. **Project Tokens & Check-Out:** OMW assigns an exclusive **object token to the project** on check-out so another project cannot silently overwrite the same object simultaneously.
3. **OMW Status Promotion:** Advancing the project's status (for example, `21` Programming → `26` **QA Test/Review** → `38` In Production `[Oracle]`) triggers configured **Transfer Activity Rules** that copy specs across Path Codes (`DV920` → `PY920` → `PD920`).
4. **Package Build & Deployment:** Code changes do not become live until CNC builds and deploys either a **Full Package** (all objects in the Path Code) or an **Update Package** (only the changed objects) from the **Deployment Server** out to the Enterprise Server and HTML/JAS Server.

#### Track B — User Defined Objects (UDOs)
Queries, Grid Formats, Personal Forms, Watchlists, **CafeOne** (Composite Application Framework — embedding related forms, charts, or web apps side-by-side inside a screen), Form Extensions, Logic Extensions, Classic Pages, and Orchestrations are **User Defined Objects (UDOs)** created directly in the web client—**requiring zero C compilation and zero Deployment Server package builds.**

UDOs follow a governed lifecycle managed through **Web OMW (`P98220W`)** and **Work With User Defined Objects (`P98220U`)** (`[Oracle]` — *Understanding UDO Statuses* & *Publishing UDOs*):

```mermaid
flowchart LR
    P["Personal<br/>(Author-private)"] -->|"Request to Publish"| PA["Pending Approval<br/>(Awaiting reviewer)"]
    PA -->|"Approve & Share"| S["Shared<br/>(Live for authorized roles)"]
    PA -->|"Reject"| RW["Rework<br/>(Returned to author)"]
    RW -->|"Edit & resubmit"| PA
    S -->|"Reserve (check out)"| RS["Reserved<br/>(Locked for edits)"]
    RS -->|"Request to Publish"| PA
    S -. "OMW transfer across envs" .-> PP["Pending Promote<br/>(Transferred to target env)"]
    PP -. "Approve & Share in target" .-> S
```

*(When promoting a UDO across environments via OMW Transfer Activity Rules—e.g., `DV` → `PY` → `PD`—transferred objects enter **Pending Promote** in the target environment and must be **Approved and Shared** while signed into that target environment `[Oracle]`. Promote dependent child UDOs such as Service Requests and Rules in the same project, and clear web caches after UDO security updates `[Oracle]`.)*

### 5.5 Security Workbench (`P00950`)

EnterpriseOne security lives in **`F00950`** (managed in **Security Workbench `P00950`**) and role memberships live in **`F95921`**. Security evaluates from most specific (User) → Roles (by sequence) → `*PUBLIC`.

EnterpriseOne offers over a dozen security types (including Tab, Hyper Exit, External Calls, Data Browser, and Media Object). Here are the **seven that matter most** (`[Oracle]` — *Security Workbench*):
1. **Application Security:** Can this user open `P4210` or run `R09801`?
2. **Action Security:** Inside an open app, can they *Add*, *Change*, *Delete*, or only *Inquire*?
3. **Row Security:** Restricts which *rows* a user can view or edit based on a data item range—**most commonly Business Unit (`MCU`) or Company (`CO`)**. Row security is the #1 surprise for new integrators: a query works for a test user and silently returns zero rows for a plant operator whose role lacks `MCU` row access.
4. **Column Security:** Hides or protects sensitive columns (such as unit cost or salary) inside an otherwise accessible form.
5. **Processing Option Security:** Prevents users from changing version Processing Options at runtime.
6. **Exclusive Application Security:** Grants access to otherwise secured data *only* when accessed through a specific designated application (`[Oracle]`).
7. **UDO Feature, Action & View Security (`P98220U` / `P00950`):** Separates *who can create/publish* UDOs (Action) from *who can see or execute* a Shared UDO such as a Classic Page or a specific Orchestration (View). **EnterpriseOne enforces UDO View Security server-side on every AIS call**—never trust UI hiding alone (`[Oracle]`).

### 5.6 Updates, ESUs, ASUs, and Staying Code-Current

Under Applications 9.2's Continuous Delivery model, Oracle ships bug fixes as **ESUs (Electronic Software Updates)** and larger functional bundles as **ASUs (Application Specific Updates)**, applied through **Change Assistant**, alongside independent **Tools Releases** deployed via Server Manager.

Here is the economic reality every JDE veteran learns the hard way: **if you modified a standard Oracle `P*` program or `B*` business function, every ESU touching that object forces a manual retrofit and re-test.** That retrofit tax is the entire reason modern EnterpriseOne invests so heavily in non-invasive extensibility.

### Check-Yourself Exercise #4

1. A company wants a Training environment that runs the exact same programs as Production (`PD920`) without touching Production's live sales orders, inventory, or document numbers. How does CNC set this up?
2. An operator can run a new Orchestration in `JDV920`. CNC promotes the OMW project to `JPY920`, and calls in `JPY920` fail with *"Endpoint not defined … or make sure it is shared to this user."* What two checks in `JPY920` separate a promotion/sharing miss from a security miss?

<details>
<summary><strong>Answers — Exercise #4</strong></summary>

1. Create a new **Environment** (e.g., `JTR920`) mapped to the **`PD920` Path Code** (identical code/specs) while using **OCM** to point **both** its **Business Data** and writable **Control Tables** (including `F0002` Next Numbers and configuration) to isolated Training databases so Training cannot corrupt Production data or consume Production document numbers.
2. First, inspect the Orchestration (and its child Service Requests/Rules) in `JPY920` **Web OMW / `P98220U`**—if it sits in `Pending Promote` or `Personal`, it has not been **Approved & Shared** in the target environment. Second, if it *is* `Shared`, inspect **UDO View Security** (`P98220U`/`P00950`) for that user's roles in `JPY920` and verify web/AIS caches were cleared.

</details>

> **Koan V:** *Every environment is a lens; OCM decides what it sees.*
>
> **Plain meaning:** Two sessions running the same program code can read completely different databases, and two users in the same environment can see different rows. Always identify the Environment, Path Code, and Role before diagnosing why data looks different.

---

## Part VI — Extending and Integrating Without Breaking the Core

Modern JD Edwards is built around one strategic principle: **keep base Oracle code untouched so you can stay code-current, and choose the lowest-retrofit tool that cleanly solves the business problem.**

### 6.1 The Extensibility Decision Table

Instead of defaulting straight to custom code—or forcing every requirement into an Orchestration—choose the right layer using this decision matrix:

```mermaid
flowchart BT
    L1["1. Configuration<br/>UDCs (F0005), Processing Options, AAIs, Order Activity Rules"]
    L2["2. Personalization & UX One<br/>Queries, Grid Formats, Personal Forms, Watchlists, Composed Pages"]
    L3["3. Non-Invasive UI & Logic Extensions<br/>CafeOne Mashups, Form Extensions, Logic Extensions (LEX)"]
    L4["4. Automation & REST Integration<br/>Orchestrator & AIS Services, Classic Pages"]
    L5["5. High-Volume / Event Integration<br/>Z-Tables (F*Z1), EDI (47), BSSV, Real-Time Events"]
    L6["6. Custom 55–59 Objects (OMW / Packages)<br/>Custom F55*, P55*, R55*, B55* — zero core modification"]
    L7["7. Modified Standard Oracle Code<br/>LAST RESORT — highest ESU retrofit cost"]

    L1 --> L2 --> L3 --> L4 --> L5 --> L6 --> L7
```

| Mechanism | Where It Runs | Typical Owner | Security Model | Testability | Upgrade / ESU Retrofit Cost | Best Used For |
|---|---|---|---|---|---|---|
| **UDCs / Processing Options / AAIs** | Enterprise Server (metadata) | Business Analyst | Table / PO Security | High (config compare) | **Near Zero** (never edit `ZJDE*`) | Business rules, defaults, accounting mappings, status ladders. |
| **UX One / Personal Forms / Watchlists** | JAS Web Client (UDO) | Power User / BA | UDO Feature & View | Medium (visual / UDO export) | **Very Low** | Role dashboards, saved searches, decluttering native forms. |
| **Form Extensions & CafeOne** | JAS Web Client (UDO) | BA / Developer | UDO View + Base App | Medium (UI / Form Service) | **Low** (survives ESUs unless base control changes) | Adding table columns to a screen, making fields mandatory, attaching an Orchestration button, embedding side-by-side context. |
| **Logic Extensions (`LEX`)** | AIS / Enterprise Server (UDO) | BA / Developer | UDO View + Table/BSFN | High (unit-testable in Studio) | **Low** | Calculations, table I/O lookups/updates, conditionals, loops, and calling BSFNs without writing C or building packages. |
| **Orchestrator & AIS** | AIS Server → JAS/Enterprise | BA / Integrator | UDO View + App/Row/Action | High (Studio Debugger, REST suites) | **Low–Medium** (Form Requests break if a form redesign changes control IDs) | Multi-step automation, external REST APIs, mobile/HMI frontends, scheduled alerts, replacing manual clicks. |
| **Z-Tables & EDI (`47`)** | Batch UBE on Enterprise Server | Integrator / Dev | Batch & Table Security | High (Proof Mode + `P*Z1` review) | **Low–Medium** | High-volume asynchronous batch loads (payroll JEs, legacy migrations, EDI 850/810/856). |
| **Custom `55–59` Objects** | Enterprise / JAS (OMW Package) | JDE Developer + CNC | Full `P00950` Security | Medium (needs package build) | **Low–Medium** (isolated in System 55–59; still verify called Oracle BSFNs) | Complex custom tables, high-speed reports, heavy C/NER logic not suited for `LEX`. |
| **Modifying Base Oracle Objects** | Enterprise / JAS (OMW Package) | JDE Developer + CNC | Full `P00950` Security | Low–Medium | **Very High** (manual retrofit on every touching ESU) | Only when zero non-invasive alternative exists. |

### 6.2 The Chronological Integration Ladder

Because JDE installations accumulate history over 25 years, a master recognizes all four generations of EnterpriseOne integration—and knows when each is still the right tool:

#### Generation 1 — Staged Batch Interoperability (`Z`-Tables) and EDI (`47`)
Before REST APIs existed, JDE solved bulk external imports with **Z-tables**—staging tables ending in `Z1` or `Z2`—and **EDI** (System `47`) for trading partners. They remain unbeatable for loading 50,000 rows reliably overnight.

Trace a real batch journal import into General Accounting (`[Oracle]` — *Journal Entry Batch Processing* & *Required Fields*):
1. **Stage into `F0911Z1`:** An external payroll or billing feed inserts raw lines into **`F0911Z1`** populated with both **EDI control keys** (`VNEDUS` User, `VNEDBT` Batch, `VNEDTN` Transaction Number, and `VNEDLN` Line Number together uniquely identify each staging row, with `VNEDTC = 'A'` Add, `VNEDTR = 'J'` Journal, `VNEDSP = '0'` Unprocessed) and **minimum business fields** (such as G/L Date, Account Number, Ledger Type, and Amount).
2. **Validate & Import (`R09110Z`):** Run the **Journal Entries Batch Processor (`R09110Z`)** first in **Proof Mode** (checks accounts and balancing without writing `F0911`, routing errors to Work Center), then in **Final Mode** (assigns Next Numbers, writes valid rows into `F0911`, and flips `VNEDSP = '1'`). Note: a transaction error can prevent that batch from processing cleanly, and re-staging an already-imported journal requires source-side duplicate protection.
3. **Correct Exceptions (`P0911Z1`):** Fix any rejected staging lines interactively in `P0911Z1` and re-run `R09110Z`.
4. **Post & Purge:** Run **`R09801`** to post `F0911` into `F0902`, then **`R0911Z1P`** to purge processed rows from `F0911Z1`.

#### Generation 2 — Business Services (`BSSV`) and Real-Time Events (`RTE`)
- **BSSV:** Enterprise-grade Java/SOAP web services running on a dedicated BSSV server, wrapping C Business Functions for strict schema-driven B2B integrations. Still present in mature shops, though largely superseded for new work by AIS/Orchestrator.
- **Real-Time Events (RTE):** Event triggers emitted from EnterpriseOne to a JMS queue (Transaction Server) when business records change—used when external systems need push notifications without polling.

#### Generation 3 — AIS (Application Interface Services)
**AIS** is EnterpriseOne's modern JSON-over-HTTPS gateway (`/jderest/*`). Crucially, AIS does not bypass EnterpriseOne's security or business logic—it authenticates as a real JDE user and speaks to the HTML/JAS server on your behalf (`[Oracle]` — *AIS REST Endpoints*):

- **Form Service (`/jderest/v2/formservice`) & AppStack (`/jderest/v2/appstack`):** Opens real interactive forms headlessly, fills controls, clicks buttons, and returns the exact screen state—errors, warnings, and grid rows included. Here is an **excerpt** of our Part II screen (`P01012` Work With Addresses) returned live by AIS Form Service (`[Observed 9.2.26.2]` — see Evidence Register `E1` in Appendix D):
  ```json
  {
    "fs_P01012_W01012B": {
      "title": "Work With Addresses",
      "data": {
        "gridData": {
          "columns": { "z_AN8_19": "Address Number", "z_ALPH_20": "Alpha Name", "z_AT1_50": "Sch Typ" },
          "rowset": [],
          "summary": { "records": 0, "moreRecords": false }
        },
        "z_AT1_54": { "title": "Search Type", "value": null }
      },
      "errors": [],
      "warnings": []
    },
    "currentApp": "P01012_W01012B_ZJDE0001",
    "sysErrors": []
  }
  ```
  Notice how Parts II–III reappear verbatim on the wire: `fs_P01012_W01012B` identifies the **Program** (`P01012`) and **Form** (`W01012B`), `currentApp` appends the **Version** (`ZJDE0001`), and Data Dictionary aliases (`AN8`, `ALPH`, `AT1`) sit inside form control IDs (`z_AN8_19`). AppStack maintains multi-screen state (`stackId`, `stateId`, `rid`) across Find/Browse → Fix/Inspect transitions.
- **Data Service (`/jderest/v2/dataservice`):** Read-only queries and aggregations over any `F*` Table or `V*` Business View—enforcing Row and Column Security (`[Oracle]`). Public v2 Data Service defaults to `outputType: "GRID_DATA"` (returning flat JSON strings and numbers; note that the JAS shell proxy `/dataservice.ais` wrapped cells in `{ internalValue, value }` unless `GRID_DATA` was explicitly sent `[Observed 9.2.26.2]`). Always check `summary.moreRecords`: AIS caps page size and truncates results unless you enable pagination (`enableNextPageProcessing: true`) and follow the returned `links[rel="next"]` URL.
- **Supporting AIS Services:** Data Dictionary Jargon (`/jderest/v2/jargonservice`), Media Object attachments (`/jderest/v2/file/{list|gettext|addtext|upload|download}`), UBE submission & PDF download (`/jderest/v2/report/*`), Watchlists (`/jderest/v2/watchlist`), Widgets (`/jderest/v2/widget/*`), Notifications (`/jderest/v2/notification/*`), Scheduler (`/jderest/v2/scheduler/*`), Discovery (`/jderest/discover`), Capabilities (`/jderest/v2/defaultconfig`), and OpenAPI catalogs (`/jderest/v3/open-api-catalog3`).
- **AIS Authentication Modes (`[Oracle]` — *AIS Authentication Overview*):**
  1. *Embedded in JAS (Classic Pages):* Piggybacks on the browser's signed-in JAS session via **PS Token** (EnterpriseOne's internal session token; requires **Keep JAS Session Open** on the AIS server `[Oracle]`).
  2. *Direct Token Auth:* `POST /jderest/v2/tokenrequest` with `{ username, password, deviceName, environment, role }` returns a session token scoped to `(token, deviceName)`.
  3. *OAuth 2.0 / OIDC Bearer JWT:* Enterprise SSO identity propagation via external identity providers (`[Oracle]`).
  - **Token Expiry Signal:** When an authenticated AIS endpoint rejects an **invalid or expired** well-formed token prior to execution, Oracle returns **HTTP `444`**—a **non-standard Oracle-specific HTTP status code** (not part of the HTTP RFCs)—with a `ServiceErrorResponse` JSON body (`[Oracle]`, `[Observed 9.2.26.2]` — see Evidence Register `E4`). By contrast, HTTP `403` has been observed for malformed token strings (`[Observed 9.2.26.2]`).

#### Generation 4 — JD Edwards Orchestrator & Orchestrator Studio
Raw AIS Form Service calls are verbose and brittle for external clients. **JD Edwards Orchestrator** lets Business Analysts and Developers assemble multi-step server-side pipelines inside **Orchestrator Studio** (hosted directly on the AIS server) and publish each pipeline as one clean, discoverable REST endpoint: `POST /jderest/v3/orchestrator/<Name>` *(warning: public AIS also allows `GET`, which can still mutate JDE records! `[Oracle]`)*

Orchestrator Studio organizes its building blocks into **seven core component families** (all governed as UDOs):
1. **Orchestrations:** The top-level workflow graph—inputs, outputs, variables, step sequence, looping, conditional branching, error handling (`Continue on Error`, retries), and file I/O.
2. **Service Requests:** The workhorse steps an orchestration calls:
   - *Form Requests* — Replay interactive `P*` screens (often recorded using the **Process Recorder**) so every Event Rule and MBF validation still fires.
   - *Data Requests* — Query or aggregate `F*` tables and `V*` views.
   - *Reports* — Launch `R*` UBE batch jobs.
   - *Connectors* — Call external REST/OpenAPI APIs, FTP, databases, or child orchestrations.
   - *Custom Requests* — Run embedded **Groovy** or deployed Java on the AIS JVM (use carefully: `System.exit()` kills the AIS JVM and `Thread.sleep()` starves worker threads).
   - *Messages, Watchlist Requests, and Attachment Requests* — Send Work Center/email alerts, evaluate Watchlist counts, or read/write `F00165` Media Objects.
3. **Rules:** Conditional predicates (visual conditions or Groovy) driving `true` / `false` branches inside an orchestration.
4. **Logic Extensions:** Visual low-code business logic supporting variables, `if/else`, `while` loops, table I/O (`fetchSingle`, `select`, `insert`, `update`, `delete`), arrays, and C Business Function (`B*`) calls—without C compilers or package builds.
5. **Integration Scaffolding:** **Connections** (centralized credentials & endpoints so secrets never live in orchestration drafts), **Cross References** (translating external/IoT IDs ↔ JDE keys), and **White Lists** (allowlisting permitted caller IDs).
6. **Event & Time Automation:** **Notifications** (subscribable user alerts with E1 form shortcuts) and **Schedules** (cron/interval jobs executed by the AIS Scheduler).
7. **Governance & UI Components:** **Workflows** (EnterpriseOne Workflow Studio approvals) and **Widgets** (dashboard KPI tiles).

*(Oracle documents two JSON **Input Message Formats**—**JDE Standard** `{ "inputs": [{ "name": "...", "value": "..." }] }` and **Generic** flat JSON—alongside repeating grid arrays and multipart file I/O `[Oracle]`. Orchestrator Studio's live **Step-Through Debugger** dates to Tools `9.2.4.3`, with Tools `9.2.26.0` adding form-by-form stepping inside multi-form requests and file-debugging enhancements `[Oracle]`—remember that live debugging executes real side-effecting JDE steps, so restrict it to DV/Sandbox environments! Operational execution history and exceptions live in **Orchestrator Monitor**, `P980060X_W980060XB`. Studio's internal `/jderest/studio/*` endpoints are private, unsupported UI internals; see [Appendix D](#appendix-d--applying-the-tao-engineering-patterns--evidence-register).)*

### 6.3 Case Study: Classic EnterpriseOne Pages (`Upload HTML Content`)

Sometimes native forms and Form Extensions still cannot simplify a high-friction task—for example, a 24-click floor workflow or a guided onboarding wizard spanning five applications. **Classic Pages** let you upload a self-contained static web application (`.zip` with `home.html` at the root) directly into EnterpriseOne as a UDO (*Personalization → Manage Content - Classic Pages* `[Oracle]`).

Inside the EnterpriseOne web shell (`E1Menu.maf`), the uploaded page runs in a browser `<iframe>` and inherits the signed-in operator's session. Oracle officially documents **`e1pagehelper.js`** (`callAISOrchestration`, `callAISService`, `getUserId`, `runE1App`) for calling Orchestrations and AIS services from a Classic Page without handling passwords (`[Oracle]`); under the hood in preview mode on Tools `9.2.26.2`, the page ran same-origin two frames deep under `window.top` and delegated to `window.top.AISProxy` (`[Observed 9.2.26.2]` — published UDO page routing and headers remain `[Unverified]`). Classic Pages are governed by Oracle's file-extension inclusion list (`E1PageContentExtensionList`), UDO View Security (`P98220U`), and Content Security Policy (Tools `9.2.8.3+` `[Oracle]`). See [Appendix D](#appendix-d--applying-the-tao-engineering-patterns--evidence-register) for pointers to deep browser-shell documentation.

### Check-Yourself Exercise #5

Using the Extensibility Decision Table, choose the lowest-retrofit JDE mechanism for each scenario:
1. Buyers need a new `"Rush - Air Freight"` option in a dropdown and a default warehouse pre-filled on their PO screen.
2. Warehouse supervisors want an existing screen (`P4312`) to hide three unused columns, make the Supplier Packing Slip field mandatory, and add a button that emails the buyer when a short shipment arrives.
3. Finance receives a nightly 25,000-line payroll file from an external HR vendor that needs to become General Ledger journal entries with proof validation before posting.

<details>
<summary><strong>Answers — Exercise #5</strong></summary>

1. **Configuration:** Add the dropdown value to the relevant **UDC (`F0005`)** and create a company-owned **Version** with the default Branch/Plant set in **Processing Options**.
2. **Form Extension + Orchestration:** Use a **Form Extension** on `P4312` to hide columns, mark the packing slip required, and attach a button calling an **Orchestration** (with a Message/Notification step) to notify the buyer—zero base code modified.
3. **Z-Table Batch Interop (`F0911Z1 → R09110Z → R09801`):** High-volume nightly payroll files are built for `F0911Z1` + Proof/Final mode `R09110Z` + `P0911Z1` exception handling rather than 25,000 interactive Form Requests.

</details>

> **Koan VI:** *Every rung up the ladder buys power today and bills you at the next upgrade.*
>
> **Plain meaning:** Configure before you extend, extend before you orchestrate, orchestrate before you build custom `55` objects, and treat modifying standard Oracle code as a last resort you must pay interest on forever.

---

## Part VII — The Way of Mastery: Failure Mechanics, Verification, and Operating JDE

You become a master of JD Edwards not when everything returns HTTP `200`, but when something fails halfway through a shift and you know *exactly* how to determine what happened without corrupting the ledger.

### 7.1 Stage 3 of the Growing Swimlane: Commit Boundaries & Lost Replies

Revisit our Receiving Dock transaction—now invoked through an Orchestration from a barcode scanner or custom page, when things go wrong:

```mermaid
flowchart LR
    Client["Client (Web / Scanner / HMI)"]
    AIS["AIS Server<br/>Orchestration: PO Receipt + Label"]
    S1["Step 1: Form Request P4312<br/>Commits F43121, F41021, F4111, F0911<br/>(Form TP applies only where configured)"]
    S2["Step 2: Connector / Print Label /<br/>Notify Buyer (Continue on Error)"]

    Client -->|"1. POST /jderest/v3/orchestrator/..."| AIS
    AIS -->|"2. Executes P4312"| S1
    S1 -->|"Step 1 committed inside E1"| S2
    S2 -. "3a. Step 2 fails → warning or error reply" .-> Client
    AIS -. "3b. Proxy times out (504) or Wi-Fi drops" .-> Client
```

Understand **transaction boundaries** with precision (`[Oracle]` — *Defining Transaction Processing for a Form*):
- **Inside an interactive form or MBF (`BeginDoc → EditLine → EditDoc → EndDoc`):** EnterpriseOne provides **configurable** Transaction Processing. Database writes roll back together *only* when the form enables Transaction Processing, the underlying Data Source supports it, and every called business function, form interconnection, or table I/O participates in that transaction boundary. Always verify a specific form version's transaction contract rather than assuming universal rollback.
- **Across orchestration steps or across an HTTP boundary:** Once Step 1 (`P4312`) commits inside EnterpriseOne, a failure in Step 2 (printing a label or calling a downstream connector) does **not** automatically undo Step 1—even if the orchestration later returns an error or warning. Likewise, if Wi-Fi drops or a proxy returns HTTP `504` after Step 1 committed, EnterpriseOne has no built-in idempotency key on `P4312`: if the client blindly retries, **Next Numbers (`F0002`) could create a second receipt** (unless open-quantity or tolerance controls happen to reject it).

### 7.2 HTTP 200 Is a Rumor: Four Response Shapes (Two Captured Live, Two Illustrative)

Never judge a JDE API call by its HTTP status code alone. Below are four response shapes—two **illustrative** hand-written shapes modeling documented form/warning structures, and two **captured live** on Tools `9.2.26.2` (`JPS920` Pristine; full provenance in Appendix D's Evidence Register):

#### Case 1 — HTTP `200` Reporting a Form Validation Rejection `[Illustrative — hand-written fixture, not live-captured]`
```json
{
  "jde__status": "ERROR",
  "jde__simpleMessage": "ERROR: Location Z-99-99 is not valid for Branch/Plant 30.",
  "ServiceRequest1": {
    "fs_P4113_W4113A": {
      "errors": [
        {
          "CODE": "0147",
          "TITLE": "Error: Location Master Invalid",
          "DESC": "Location Z-99-99 does not exist in F4100."
        }
      ]
    }
  }
}
```
- **What this teaches:** An HTTP `200` can still carry a nested form validation rejection (`fs_P4113_W4113A.errors`). *(Note: Oracle's 9.2.5.4 response-message docs show terminal orchestration exceptions returning HTTP `500`, so always inspect both HTTP status and nested form `errors`—and in a multi-step orchestration, verify no earlier step committed before assuming zero writes occurred.)*

#### Case 2 — HTTP `200` With `Continue on Error` Ambiguity `[Illustrative — hand-written fixture, not live-captured]`
```json
{
  "jde__status": "WARNING",
  "jde__simpleMessage": "WARNING: Orchestration continued on error after step FormRequest_P4312.",
  "ServiceRequest1": {
    "status": "WARNING",
    "errors": [
      { "CODE": "4140", "TITLE": "Warning: Over-Receipt Tolerance Exceeded" }
    ]
  }
}
```
- **What this teaches:** Oracle Tools `9.2.5.4+` introduced `jde__simpleMessage` and `jde__status` (`[Oracle]` — though Oracle does not publish an exhaustive enum of `jde__status` values). When an orchestration enables **Continue on Error**, an inner step can fail or warn while later steps keep running. Treating a warning envelope as clean success—or retrying blindly—is dangerous.

#### Case 3 — HTTP `500` on a Nonexistent Orchestration `[Observed 9.2.26.2 · E5]`
```json
{
  "message": "Endpoint not defined: E1_NONEXISTENT_CAPTURE_ORCH. Add the orchestration, or make sure it is shared to this user.",
  "exception": "Exception",
  "status": "ERROR"
}
```
- **What this teaches:** Calling a deliberately nonexistent orchestration name on `9.2.26.2` returned HTTP **`500`** (not `404`!). Notice the error text itself names the two most common operational causes: a misspelled name or missing UDO Sharing / View Security (`P98220U`)—though verifying an existing-but-unshared orchestration is a separate test.

#### Case 4 — Minimal Read-Only Success With Zero `jde__status` `[Observed 9.2.26.2 · E6]`
```json
{ "Count": "28" }
```
- **What this teaches:** This live read-only count orchestration on a Pristine (`JPS920`) demo environment returned `{ "Count": "28" }` with zero `jde__*` fields (and a numeric count serialized as a string). Orchestrations can return arbitrary custom output schemas—so an integration parser cannot assume `jde__status` is always present, nor assume an empty error list proves an incomplete multi-step write succeeded.

### 7.3 The Discipline of Verification

Because JDE mutations span physical inventory and accounting ledgers, reliable integrations separate every write outcome into **three** states—never a naive boolean `ok / not ok`:

```mermaid
stateDiagram-v2
    [*] --> Dispatched: Record intent before sending
    Dispatched --> Confirmed: Documented success contract (or matching JDE record)
    Dispatched --> Failed: Pre-execution rejection (HTTP 4xx, 444 invalid token, or recognized non-execution error)
    Dispatched --> Unconfirmed: Timeout, network drop, other HTTP 5xx, WARNING / Continue-on-Error, or uncertain multi-step ERROR

    Failed --> Dispatched: Safe to fix input / re-auth & retry
    Unconfirmed --> Reconcile: NEVER auto-retry — query JDE tables/forms first
    Reconcile --> Confirmed: Matching record found in JDE (e.g. F43121 / F4111 / F0911)
    Reconcile --> Failed: JDE evidence confirms no write occurred
```

Two rules make this state diagram airtight:
1. **Confirm from a contract or from JDE itself:** Only mark a write `Confirmed` when the response satisfies the operation's documented success contract (for example, returning the newly assigned Document Number) or when a follow-up read finds the record in JDE. Only retry after a **known pre-execution rejection** (such as an authenticated AIS endpoint's HTTP `444` invalid-token rejection, or a recognized `ServiceErrorResponse` naming an undefined endpoint) or reliable database evidence that no write occurred.
2. **Never auto-retry ambiguous outcomes:** Remember that in a multi-step orchestration, even a final `ERROR` can follow an earlier committed step, and an empty error list can accompany an incomplete result. When in doubt, inspect EnterpriseOne first.

### 7.4 Operating and Troubleshooting EnterpriseOne

When something goes wrong in a real EnterpriseOne environment, masters do not guess—they know which window into the machine holds the evidence:

| Symptom | Where to Look First | What You Will Find |
|---|---|---|
| User cannot see a menu, screen, row, or orchestration | **Security Workbench (`P00950`)** & **UDO Security (`P98220U`)** | Missing Application/Action/Row (`MCU`) rule, unshared UDO (`Pending Promote` / `Personal`), or stale browser/AIS cache. |
| Interactive screen throws a red field error or validation failure | **Item Help** → **Data Dictionary (`P92002`)** + **`jdedebug.log`** | The exact Data Dictionary error ID, its full glossary/cause text in `P92002`, and the exact BSFN line in `jdedebug.log` that threw it. |
| Screen crashes with *"Async Business Function Failed"* or *"Call Object Kernel"* error | **Enterprise Server `jde.log`** & **Server Manager** | C Business Function crash, zombie kernel process, or spec mismatch after a package deploy. |
| Submitted batch job (`R*`) never finished or produced blank output | **Fast Path `WSJ`** (`F986110` `JCJOBSTS`) + **Work Center (`P012501`)** + **UBE PDF / Debug Log** | Job in queue (`S`), waiting (`W`), on hold (`H`), errored (`E`), empty Data Selection, or Proof Mode left enabled in Processing Options. |
| Financial balances don't match operational movements | **`F0011` (Batch Control)** + **`R09801` (G/L Post)** + **Integrity Reports (`R007031`, `R41544`, `R41543`, `R43450`)** | Unposted batch (`GLPOST` blank), out-of-balance batch, missing AAI (`F0012`/`F4095`), or wrong Line Type (`F40205`). |
| REST / Orchestration call fails or times out | **Orchestrator Monitor (`P980060X_W980060XB`)** + **AIS Server Logs (Server Manager)** + **JAS Logs** | Invalid/expired token (`444`), `Keep JAS Session Open` misconfiguration, hidden Form Service validation error, or Groovy JVM exception. |
| Need to verify raw database truth right now | **Data Browser (`DATABROWSE`)** inside E1 Web Client | Live read-only inspection of any `F*` table or `V*` view respecting JDE security and Data Dictionary formatting. |

### 7.5 Stage 4 — The Complete Map of Proof

Keep this one diagram in your head. It returns to the receiving dock from Page 1 and answers **"What has actually happened?"** with the exact EnterpriseOne table that proves every single stage:

```mermaid
flowchart LR
    subgraph Proof["Stage 4: Where Truth Lives — From Receiving Dock to Paid Ledger"]
        direction LR
        P1["1. PO Created<br/>P4310<br/>Proof: F4301 / F4311<br/>(KCOO+DOCO+DCTO+SFXO+LNID)"]
        P2["2. Goods Received<br/>P4312<br/>Proof: F43121 (Receiver)<br/>F4111 (Cardex) • F41021 (Stock)<br/>F0011 / F0911 Batch 'O'"]
        P3["3. Voucher Matched<br/>P4314<br/>Proof: F0411 (AP Ledger)<br/>F0011 / F0911 Batch 'V'<br/>Reconcile RNV: R43450"]
        P4["4. Posted to G/L<br/>R09801<br/>Proof: F0902 (Balances)<br/>F0911 GLPOST='P'<br/>F0011 Status='D'"]
        P5["5. Supplier Paid<br/>P04571 → R09801<br/>Proof: F0413 / F0414<br/>Batch 'K' posted to F0902"]

        P1 --> P2 --> P3 --> P4 --> P5
    end
```

### 7.6 The Collected Koans of JDE

1. **The Empty Vessel:** *The business runs in the warehouse, but it survives in the ledger.*
2. **The First Screen:** *Behavior lives in the version.*
3. **The Grammar of the Ledger:** *Everyone is an address, and the form is the API.*
4. **The River of Transactions:** *The status code is the workflow, and nothing is posted until it is posted.*
5. **The Machine Beneath:** *Every environment is a lens; OCM decides what it sees.*
6. **Extending Without Breaking:** *Every rung up the ladder buys power today and bills you at the next upgrade.*
7. **The Way of Mastery:** *A 200 is a rumor; JD Edwards is the record.*

### 7.7 Mastery Capstone Exercises

Test whether you can trace an unfamiliar problem end to end and decide what is safe (answers below):

1. **Locate the Evidence:** A buyer swears PO `#40118` (`KCOO = "00001"`, `DCTO = "OP"`, `LNID = 1.000`, Branch/Plant `30`) was received yesterday afternoon, yet Accounts Payable says they cannot find anything to match in `P4314`, and the warehouse supervisor says on-hand stock looks unchanged. List the exact tables and correlation keys you check in Data Browser to prove what actually happened—and what would distinguish "never received" from "received under a different PO/environment" or "already vouchered"?
2. **Explain the Discrepancy:** A developer builds an Orchestration using a Form Request on `P4210` (`ZJDE0001`). It works flawlessly in `JDV920`. After CNC promotes it to `JPY920`: (a) sales orders suddenly skip credit holds, and (b) one regional user gets zero rows when querying open orders. What evidence in `JPY920` confirms each cause?
3. **Decide Whether a Retry Is Safe:** A dock handheld scanner calls an orchestration that executes `P4312` (receiving 60 of 100 open valves) and then calls an external ZPL label printer connector. After 120 seconds, the proxy returns HTTP `504 Gateway Timeout`. Meanwhile, a second scanner calls the same orchestration and immediately receives HTTP `444` (`Invalid Token`). For which scanner is retrying safe, what could happen if the `504` scanner retries blindly (both for 60 qty and for a smaller 20-qty partial), and what two separate outcomes must the operator verify?

<details>
<summary><strong>Answers — Capstone Exercises</strong></summary>

1. Query using the full composite key (`KCOO = "00001"`, `DOCO = 40118`, `DCTO = "OP"`, `LNID = 1000`, `SFXO`, and `MCU = "          30"`):
   - **`F4311`** (PO Detail): inspect `UOPN`, `UREC`, `LTTR`, `NXTR`. If `UOPN` is still full and `UREC = 0`, the receipt never updated this PO line in this environment.
   - **`F43121`** (PO Receiver): check by `KCOO + DOCO + DCTO + LNID` (and receipt number `DOC` / `MATC`). If a receipt exists with `MATC` already matched, AP already vouchered it; if open, check `P4314` filters/version.
   - **`F4111`** (Item Ledger / Cardex): search by `DOCO = 40118` / `DCTO = "OP"` (and item + `MCU`) for an `OV` movement, then check **`F41021`** (`PQOH`) and **`F0011`/`F0911`** for the `O` batch. Checking `F4111` by Item + `MCU` + date also catches whether the clerk accidentally received against the wrong PO number.
2. **(a)** Compare `P4210` `ZJDE0001`'s Processing Options between `JDV920` and `JPY920`—calling an Oracle-shipped version means differing POs (such as credit hold checking disabled in `JPY920`) change runtime behavior silently. Always create and promote a company-owned version. **(b)** Check `P00950` / `F00950` **Row Security** (restricting the user's `MCU` or `CO` range) versus **UDO View Security** (`P98220U`)—if the user can see *some* branches in Data Browser but not the test branch, it is Row Security; if the orchestration itself fails with a permission/endpoint error, it is UDO View Security.
3. **HTTP `444` scanner:** Safe to re-authenticate and retry—an authenticated AIS endpoint's `444` invalid-token response is a pre-execution rejection before `P4312` runs. **HTTP `504` scanner:** **NOT safe to auto-retry!** The timeout could have occurred *after* `P4312` committed (for example, while hanging on the label printer connector). If the scanner retries blindly: on a 60-of-100 receipt (40 left open), over-receipt tolerance *might* block the duplicate, **but on a 20-qty partial, a blind retry would silently double-receive 40 valves**—proving tolerance warnings are not an idempotency guarantee! Verify two **separate** outcomes: (1) check `F43121` / `F4111` to see if the receipt landed in JDE, and (2) check the physical dock printer to see if the ZPL label printed.

</details>

### 7.8 The Mastery Checklist

You have crossed from JDE beginner to practitioner-master when you can comfortably do all ten of the following:
- [ ] Click `Help → About` and Item Help on any unfamiliar screen and trace it to its `P*` program, `W*` form type, Version (`T*` PO template), `V*` view, `F*` table, and `F9200` Data Dictionary alias.
- [ ] Read any unfamiliar `F*` table cold using 2-letter prefixes (`AB`, `SD`, `PD`, `GL`, `IM`, `LI`), core aliases (`AN8`, `MCU`, `ITM`/`LITM`, `DOCO`/`DCTO`/`KCOO`/`LNID`), and composite keys.
- [ ] Reconcile a physical movement (`F41021`/`F4111`) all the way through subledger (`F43121`/`F0411`/`F03B11`), unposted batch (`F0011`/`F0911`), and posted Trial Balance (`R09801` → `F0902`, including `PC`/`RC` offsets and `R43450`).
- [ ] Diagnose an "Order won't advance" or "AAI Not Found" issue using `F40203`, `F40205`, `F4209`, `F0012`, and `F4095`.
- [ ] Explain why a user sees different code or different data across `JDV920` / `JPY920` / `JPD920` using Path Codes, OCM Data Sources, and `P00950` Row Security.
- [ ] Guide a change cleanly through either Classic OMW + Package Build or Web OMW + UDO Lifecycle (`Personal → Pending Approval → Shared → Pending Promote`) without breaking upgrades.
- [ ] Pick the lowest-retrofit tool from the Extensibility Decision Table (Configuration vs. Form/Logic Extension vs. Orchestrator vs. Z-Table vs. Custom `55`).
- [ ] Explain why `See`, `Store`, and `Wire` formats differ for blank-padded `MCU`, zero-padded vs. numeric keys, `CYYDDD` dates, implied decimals, and `0` vs. blank.
- [ ] Distinguish pre-execution rejections (`4xx`, `444`) from ambiguous outcomes (`5xx`, timeouts, `WARNING` / `Continue on Error`, multi-step `ERROR`)—and verify in JDE before retrying.
- [ ] Inspect `WSJ` (`F986110`), Work Center (`P012501`), Data Browser, Orchestrator Monitor (`P980060X_W980060XB`), and Server Manager logs (`jde.log`/`jdedebug.log`/AIS) to answer *"What has actually happened?"*

---

## Appendices

### Appendix A — Brief History & Release Taxonomy

| Era | Milestone | Why It Still Matters Today |
|---|---|---|
| **1977** | Founded in Denver, CO by Jack Thompson, Dan Gregory, and Ed McVaney. | Financial and accounting rigor baked into the core data model (`F0010`, `F0011`, `F0911`, `F0902`). |
| **1980s–1990s** | **JD Edwards World** on IBM System/38 & AS/400. | Origin of 6-digit Julian dates (`CYYDDD`), right-justified strings, implied decimals, and 2-letter column prefixes (`AB*`, `SD*`, `GL*`). |
| **1996** | **OneWorld** launched with **CNC** architecture. | Decoupled UI, logic, and database across Windows, UNIX, Linux, IBM i, Oracle DB, SQL Server, and DB2. |
| **2003–2005** | Acquired by **PeopleSoft** (2003), then **Oracle** (2005); renamed **EnterpriseOne**. | Long-term enterprise backing under Oracle's *Applications Unlimited* commitment (`[Oracle]`). |
| **2015–Present** | **EnterpriseOne 9.2 Continuous Delivery** + annual **Release 22 / 23 / 24 / 25 / 26** marketing bundles (`[Oracle]`). | Eliminated disruptive major-version re-implementations; shifted innovation into UDOs, UX One, Form/Logic Extensions, AIS, and Orchestrator. Always check both **Applications 9.2** update level and **Tools Release** (`9.2.x.y`, e.g., `9.2.26.2`) separately. |

---

### Appendix B — Object Prefixes, System Codes & One-Page Cheat Sheet

#### Object Prefix Reference (`[Oracle]`)
| Prefix | Meaning | Example |
|---|---|---|
| `P` | Interactive Application (Program) | `P4310` (PO Entry), `P01012` (Address Book) |
| `W` | Interactive Form inside a Program | `W4310A`, `W01012B` |
| `F` | Physical Database Table ("File") | `F4311`, `F41021`, `F0911` |
| `V` | Business View (table projection / join) | `V4211A`, `V0094C` |
| `R` | Batch Application / Report (UBE) & Table Conversions (`R89*`) | `R09801` (G/L Post), `R42800` (Sales Update), `R89*` (Table Conversions) |
| `B` | C Business Function (BSFN) | `B4200310` |
| `N` | Named Event Rule (NER) | `N4200790` |
| `D` | Data Structure (BSFN / form parameter contract) | `D4200310A` |
| `T` | Processing Option Template | `T4210` (Processing Options for `P4210`) |
| `GT` | Generic Text / Media Object Structure (records/text in `F00165`) | `GT4201`, `GT0411`, `GT4108` |

#### Key Functional System Codes (`UDC 98/SY`)
| Code | Module | Signature Objects |
|---|---|---|
| `00` | Foundation / Environment | `F0002` (Next Nos), `F0004`/`F0005` (UDCs), `F0006` (Business Units), `F0010` (Companies), `F0011` (Batch Control), `F0012` (Fin AAIs), `F00165` (Media Object Records), `P00950` (Security) |
| `01` | Address Book | `P01012` / `F0101`, `P012501` (Work Center) |
| `03B` | Accounts Receivable | `P03013` / `F03012` (Customer Master), `P03B2002` / `F03B11` (AR Ledger), `P03B102` (Receipts) |
| `04` | Accounts Payable | `P04012` / `F0401` (Supplier Master), `P0411` / `F0411` (AP Ledger), `P04571` / `F0413`/`F0414` (Payments) |
| `09` | General Accounting | `P0911` / `F0911` (Account Ledger), `F0901` (Account Master), `F0902` (Account Balances), `R09801` (G/L Post), `F0911Z1` / `R09110Z` / `P0911Z1` / `R0911Z1P` (Batch JE) |
| `12` / `13` / `17` | Capital Asset Management | `P1201`/`F1201` (Assets), `P12120` (Meter Readings), `P12115` (Location Transfer), `P13714`/`P17714` (Equipment WOs) |
| `30` / `31` / `37` / `48` | Manufacturing & Quality | `P3002` (BOM), `P48013`/`F4801` (WO Master), `P31113` (Issues), `P31114` (Completions), `P3711` (QA Tests) |
| `34` | Requirements Planning (MRP) | `R3482`/`R3483` (MPS/MRP), `F3411` (Action Messages) |
| `40` | Inventory / OP Base | `F40203` (Order Activity Rules), `F40205` (Line Types), `F4095` (DMAAIs) |
| `41` | Inventory Management | `F4101` (Item Master), `F4102` (Item Branch), `F41021` (Item Location), `F4111` (Item Ledger), `P4113` (Transfers), `P4114` (Adjustments), `P4141` (Cycle Count Entry), `P41240` (Cycle Count Review), `F4141`, `P4108`/`F4108` (Lots), `R41544`/`R41543` (Integrity) |
| `42` | Sales Order Management | `P4210` (`F4201`/`F4211`), `F4209`/`P42070` (Held Orders), `P4205` (Ship Confirm), `R42565` (Invoices), `R42800` (Sales Update) |
| `43` | Procurement | `P4310` (`F4301`/`F4311`), `P4312` (`F43121` Receipts), `P4314` (Voucher Match), `P43070` (Budget Holds), `P43081` (Approvals), `R43450` (RNV Report) |
| `46` | Warehouse Management | `F4600` (Warehouse Requests), `F4611` (Putaway/Pick Suggestions) |
| `47` | Electronic Data Interchange (EDI) | `F47*` inbound/outbound EDI staging tables |
| `49` | Transportation Management | `P4915`, `F4215` (Shipment Header), `F49211` (Sales Order Detail Tag File) |
| `51` / `52` | Job Cost & Contract Billing | Job budgets, progress billing |
| **`55–59`** | **Customer Custom Code** | Reserved by Oracle so upgrades never overwrite custom objects (e.g., `F55*`, `P55*`). *(Codes `60–69` are occasionally cited for Oracle custom development `[Unverified]`.)* |
| `92` / `95` / `98` | Data Dictionary, Security & Tools | `F9200`/`P92002` (DD), `F95921` (Roles), `P954000` (Soft Coding), `F983051`/`F98306` (Versions/PO Text), `F986110` (Job Control), `P98220U`/`P98220W` (OMW Web / UDOs), `P980060X` (Orch Monitor) |

---

### Appendix C — Glossary of Core JDE Terms & Data Dictionary Aliases

- **AAI / DMAAI:** Automatic Accounting Instruction (`F0012` financial / `F4095` distribution & manufacturing) resolving business transactions to `BusinessUnit.Object.Subsidiary` G/L accounts.
- **AIS:** Application Interface Services — JSON/REST gateway (`/jderest/*`) and host for Orchestrator & Orchestrator Studio.
- **`AN8`:** Address Number — unique numeric identifier in `F0101` (customers, suppliers, employees, users).
- **Batch Type:** Code in `F0011` identifying the source module of a G/L batch (`G` General Accounting, `V` Vouchers, `K` AP Payments, `IB` Invoices, `RB` Cash Receipts, `O` PO Receipts, `N` Inventory).
- **BSFN:** Business Function (`B*` in C, `N*` in Named Event Rules) — compiled server-side business logic.
- **CafeOne:** Composite Application Framework — embedding related JDE forms, charts, or web apps side-by-side on one screen with live context passing.
- **CNC:** Configurable Network Computing — JDE's multi-tier architecture decoupling UI, logic, and data via OCM.
- **`CO` / `KCO` / `KCOO`:** Company / Document Company / Order Company (`F0010`).
- **Data Browser (`DATABROWSE`):** EnterpriseOne's built-in read-only table and Business View viewer respecting JDE security and Data Dictionary formatting.
- **Data Dictionary (`F9200` / `P92002`):** Central metadata registry defining field types, decimals, validation rules, error glossaries, and industry jargon labels.
- **`DOC` / `DOCO` & `DCT` / `DCTO`:** Document / Order Number and Document / Order Type (`UDC 00/DT`).
- **Environment:** Login target (e.g., `JDV920`, `JPY920`, `JPD920`) combining one Path Code with OCM-mapped Data Sources.
- **ESU / ASU:** Electronic Software Update (bug patch) / Application Specific Update (functional update bundle).
- **Fast Path:** Command bar shortcut jumping directly to an application (`P01012`, `WSJ`, `BV`, `DATABROWSE`).
- **Form Extension / Logic Extension (`LEX`):** Web-authored UDOs modifying form layouts/validations or adding low-code server logic without touching base specs.
- **`ITM` / `LITM` / `AITM`:** Short (internal numeric), 2nd (primary user-facing), and 3rd (catalog) Item Numbers (`F4101`).
- **JAS:** Java Application Server (HTML Server) rendering EnterpriseOne's web interface (`E1Menu.maf`).
- **JDENet:** EnterpriseOne's internal network middleware protocol between JAS and Enterprise Server kernels.
- **Line Type (`F40205`):** Rule deciding whether an order line touches Inventory, G/L, AR/AP, or is text-only (`S`, `N`, `J`, `T`).
- **`LNID`:** Line Number on an order detail table (`F4211`, `F4311`).
- **`LTTR` / `NXTR`:** Last Status / Next Status driving Order Activity Rules (`F40203`).
- **MBF (Master Business Function):** Suite of C Business Functions (`BeginDoc → EditLine → EditDoc → EndDoc`) enforcing transactional integrity for an entire document family.
- **`MCU`:** Business Unit / Branch/Plant / Cost Center (`F0006`), stored right-justified with leading spaces.
- **Next Numbers (`F0002` / `F00021`):** Automatic sequential numbering tables for orders, batches, documents, and Address Book records.
- **OCM:** Object Configuration Manager (`F986101`) routing objects to servers and database Data Sources per Environment.
- **OMW:** Object Management Workbench — change control, project check-out tokens, and environment promotion for classic objects and UDOs (`P98220W`).
- **Order Activity Rules (`F40203`):** Status ladder (`LTTR → NXTR`) controlling the allowed processing sequence for an Order Type and Line Type.
- **Path Code:** Named repository of application code and specifications (e.g., `DV920`, `PY920`, `PD920`, `PS920`).
- **`PQOH`:** Primary Quantity On Hand (`F41021`).
- **Processing Option (`T*`):** Configuration parameter attached to a Version controlling runtime defaults, validations, and visibility without code changes.
- **PS Token:** EnterpriseOne's internal session token passed between JAS and AIS for authenticated in-browser sessions.
- **QBE:** Query By Example — the filter input row at the top of Find/Browse, Search & Select, and some detail grids.
- **RNV:** Received Not Vouchered — interim accrual liability between PO Receipt (`P4312`) and AP Voucher Match (`P4314`), reconciled with `R43450`.
- **UBE:** Universal Batch Engine (`R*`) — EnterpriseOne's batch report and processing runtime (`WSJ` / `F986110`).
- **UDC (`F0004` / `F0005`):** User Defined Code — configurable `System / Record Type` dropdown tables.
- **UDO:** User Defined Object — web-authored, upgrade-safe personalization, extension, page, or orchestration artifact.
- **UX One:** Oracle's role-based landing-page framework combining *Alert* (Watchlists), *Analyze* (Charts), and *Act* (CafeOne / EnterpriseOne Search).
- **Version (`F983051`):** A named configuration preset of an interactive program (`P*`) or batch report (`R*`) carrying its own Processing Options (and Data Selection/Sequencing for UBEs).
- **Work Center (`P012501`):** EnterpriseOne's internal inbox where batch errors, workflow approvals, and system messages are delivered.
- **Z-Table (`F*Z1` / `F*Z2`):** Inbound interoperability staging table validated and loaded into live `F*` tables by a batch processor (e.g., `F0911Z1 → R09110Z → F0911`).

---

### Appendix D — Applying the Tao: Engineering Patterns & Evidence Register

This repository (**Rondo / E1 Stacks**) applies the principles of this guide across four modern surfaces—**EnterpriseOne Classic Pages**, **Rugged Android/iOS Handhelds**, **Ignition 8.3 Plant-Floor HMIs**, and an **Orchestrator Workbench**—without modifying core Oracle code. Everything below is separated from core JDE theory: these are engineering patterns built *on top of* JDE's rules, plus empirical observations captured against a live Tools `9.2.26.2` Pristine (`JPS920`) environment.

#### 1. Evidence Register (Cited Fixtures & Captures)
| ID | Fixture / Source | Environment | Provenance | What It Establishes (and Its Limit) |
|---|---|---|---|---|
| `E1` | `fixtures/jde/stacks--ais-formservice-p01012-live--ordinary--success.json` | `JPS920` (Pristine) | **Live capture** (`9.2.26.2`) | Live `fs_P01012_W01012B` structure, `currentApp: "P01012_W01012B_ZJDE0001"`, control IDs `z_AN8_19` / `z_ALPH_20`. |
| `E2` | `fixtures/jde/stacks--ais-databrowse-f41021-live--ordinary--success.json` | `JPS920` (Pristine) | **Live capture** (`9.2.26.2`) | Right-justified blank-padded `"F41021_MCU": "          30"`, single-space `" "` for empty `LOCN`/`LOTN`, numeric `PQOH`, `moreRecords: true`, and `links[rel="next"]`. Does *not* prove SQL decimal scaling. |
| `E3` | `fixtures/jde/stacks--jde-orch-updatemanager-getenvironmentlist--ordinary--success.json` | `JPS920` (Pristine) | **Live capture** (`9.2.26.2`) | Business View `V0094C` orchestration output returning ISO-formatted calendar date `"2017-05-31"` alongside `jde__status: "SUCCESS"`. |
| `E4` | `fixtures/jde/stacks--ais-invalid-token-live--ordinary--failure.json` | `JPS920` (Pristine) | **Live capture** (`9.2.26.2`) | Invalid AIS token returns HTTP `444` with `ServiceErrorResponse` (`status: "ERROR"`). |
| `E5` | `fixtures/jde/stacks--ais-unknown-orch-live--ordinary--unknown.json` | `JPS920` (Pristine) | **Live capture** (`9.2.26.2`) | Calling a deliberately nonexistent orchestration returns HTTP `500` (`Endpoint not defined ... Add the orchestration, or make sure it is shared to this user`). Unshared-but-existing orchestrations remain a separate test. |
| `E6` | `fixtures/jde/stacks--jde-orch-07-unposted-je-batches--ordinary--success.json` | `JPS920` (Pristine) | **Live capture** (`9.2.26.2`) | Read-only orchestration `JDE_ORCH_07_Unposted_JE_Batches` returns `{ "Count": "28" }` with zero `jde__*` fields. Does *not* document its internal query. |
| `I1` | `fixtures/jde/stacks-p4113-validation-failure.json` | `JDV920` | **Illustrative (hand-written)** | Models an HTTP `200` nested `fs_P4113_W4113A.errors` rejection for classifier testing; not a live capture. |
| `I2` | `fixtures/jde/stacks-p4312-warning-unknown.json` | `JDV920` | **Illustrative (hand-written)** | Models an HTTP `200` Continue-on-Error `WARNING` envelope for classifier testing; not a live capture. |

#### 2. Rondo's Operational Safety Patterns (Built on Top of JDE)
- **Three-Way Outcome Classification (`Confirmed` / `Failed` / `Unconfirmed`):** Rondo's own operational model (`packages/rondo-stacks/src/classify.ts`), translating JDE's lack of cross-step rollback and Next Numbers duplication risk into write-ahead checkpoints (`sessionStorage` for tab-session recovery + Web Locks on web, `expo-sqlite` `WAL`+`FULL` on rugged handhelds, Gateway SQLite on Ignition). Ambiguous single mutations halt behind a guarded reconciliation check; bulk batches fail-stop on the first `Unconfirmed` row; offline queueing is strictly opt-in (`offlineQueueable: true`) with a FIFO conflict barrier. See [ARCHITECTURE.md](./ARCHITECTURE.md) and [ROADMAP.md](./ROADMAP.md).
- **Plant-Floor & Handheld Edge Patterns:** Ignition 8.3 Java 17 Gateway `.modl` proxying `/jderest/*` so credentials and CORS never touch shared HMI browsers, with OPC-UA tag quality gates (never coercing `Bad`/`Uncertain` tags to `0`) and `onSuccess`-only PLC handshakes ([IGNITION_SETUP.md](./IGNITION_SETUP.md)); rugged Android/iOS scanner support with inline HTTP `444` re-auth that preserves in-flight scan state ([ANDROID_BUILD_AND_DEVICE_GUIDE.md](./ANDROID_BUILD_AND_DEVICE_GUIDE.md), [BA_WORKFLOWS.md](./BA_WORKFLOWS.md)).

#### 3. Classic Page Packaging & Shell Findings
- **Upload rules:** `E1PageContentExtensionList` allows 22 file extensions by default (rejecting `.json`, `.txt`, `.map`, `.woff2`) and forbids `;`, `:`, and multi-dot filenames (`[Oracle]`); stray `.DS_Store` upload failures are reported by practitioners (`[Community]`); exact behavior when `home.html` is missing from a zip remains `[Unverified]`.
- **Browser shell & helper traps (`[Observed 9.2.26.2]` & `[Helper]`):** `top.getUserId()` and `top.getEnvironment()` fire synchronous XHRs on every call (prefer `top.getUserInfo()` once); `top.AISProxy.callService` mutates its input object in place (clone before calling); Oracle's `e1pagehelper.js` `callAISOrchestrationV2` drops its 4th `version` argument; `E1AJAX` has error branches that silently drop callbacks (requiring a timeout guard); and `/jargon.ais` returns `404` while `/jargonservice.ais` works. Full inventory: [JDE_CLASSIC_PAGES.md](./JDE_CLASSIC_PAGES.md) and [JDE_HOST_SURFACE.md](./JDE_HOST_SURFACE.md).

#### 4. Orchestrator Studio Internal Surface (`[Observed 9.2.26.2]` — Private / Unsupported)
- Probing Tools `9.2.26.2` cataloged **19 Studio component mappings** across 11 internal `udoType` codes (`ORCH`, `SREQ` ×8 subtypes, `RULE`, `LEX`, `NTF`, `SCHEDULE`, `CONNECTIONS`, `XREF`, `WLST` ×2, `WORKFLOW`, `WIDGET`).
- Studio's internal `udolist.js` maps numeric UDO status codes (`0` Personal, `1` Pending Approval, `2` Rework, `3` Reserved, `4` Shared) separate from the named statuses administrators see in `P98220U`, and prefixes tree IDs like `4:ORC_...` (which must be stripped before calling `getSingle`). WebLogic `/jderest/studio/*` requires `Accept-Encoding: identity` from Node `undici`, returns HTTP `200` `{ "error": "..." }` on duplicate UDO names, and echoes XML from `save/{type}`. Full report: [JDE_ORCHESTRATOR_STUDIO_SURFACE.md](./JDE_ORCHESTRATOR_STUDIO_SURFACE.md).

---

### Appendix E — Unverified Register

Every EnterpriseOne installation differs by Tools Release, JAS/AIS configuration, and custom security setup. Treat the following as `[Unverified]` until tested against your own target environment (see also [JDE_CLASSIC_PAGES.md](./JDE_CLASSIC_PAGES.md) and [TESTING.md](./TESTING.md)):

- **Published Classic Page routing & CSP headers:** Preview behavior (`/jde/temp/.../home.e1page` with no CSP header on `9.2.26.2`) is observed, but served URLs, `document.baseURI`, and CSP headers for *published* UDO Classic Pages vary by Tools release (`9.2.7.2` vs `9.2.8.3+` vs `9.2.26.2`) and `P954000` soft coding.
- **Exact `AISProxy` callback payloads on every failure path:** Error, warning, expired-session (`444`), timeout, and OAM/SSO redirect callback shapes should be captured on your target JAS build.
- **AIS Data Service filter auto-justification vs. Form Service:** Whether an unpadded `MCU` filter (`"30"` vs `"          30"`) matches identically across Form Service and Data Service queries should be tested on your AIS version.
- **AIS decimal scaling per field:** Confirm on your target service with a non-zero decimal field rather than inferring from an integer sample.
- **Empty `{}` orchestration replies & missing `home.html` uploads:** Verify on your site's Tools build and orchestration designs.
- **Tab-switching iframe teardown & Blob downloads in JAS:** Whether switching EnterpriseOne tabs destroys a running Classic Page iframe mid-operation or blocks client-side file downloads depends on Tools build and browser policies.
- **Custom system codes `60–69`:** System codes `55–59` are Oracle's documented customer range; verify local CNC conventions before touching `60–69`.

---

### Appendix F — Curated Oracle Official Documentation & Community Links

#### Core ERP, Forms, Data Model & Accounting (`[Oracle]`)
- **Foundation Guide (Navigation, Forms, UDCs, Processing Options):** https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotfo/foundation-guide.pdf
- **Form Design Aid — Configuring Forms & Transaction Processing:**
  - https://docs.oracle.com/en/applications/jd-edwards/development-tools/9.2.x/eotfd/configuring-forms-at-design-time.html
  - https://docs.oracle.com/en/applications/jd-edwards/development-tools/9.2.x/eotfd/defining-transaction-processing-for-a-form.html
- **Composite Keys List & UDC Tables / Hard-Coded UDCs:**
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eoabe/composite-keys-list.html
  - https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotra/understanding-udc-tables.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotfo/deleting-a-udc.html
- **Procurement — Implementation Guide & Three-Way Voucher Match:**
  - https://docs.oracle.com/en/applications/jd-edwards/supply-management/9.2/eoapr/procurement-management-implementation-guide.pdf
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eoatp/purchasing-for-stock-items-three-way-voucher-match.html
- **Sales Order Management — Implementation Guide, Sales Update (`R42800`) & AAIs:**
  - https://docs.oracle.com/en/applications/jd-edwards/supply-chain-manufacturing/9.2/eoaso/sales-order-management-implementation-guide.pdf
  - https://docs.oracle.com/en/applications/jd-edwards/supply-chain-manufacturing/9.2/eoaso/understanding-sales-update-reports.html
  - https://docs.oracle.com/en/applications/jd-edwards/supply-chain-manufacturing/9.2/eoaso/understanding-aais-used-by-the-sales-update-program.html
  - https://docs.oracle.com/en/applications/jd-edwards/supply-chain-manufacturing/9.2/eoaso/understanding-journal-entry-batch-review-and-approval.html
- **General Accounting — Batch Types, Batch Journal Import (`F0911Z1`/`R09110Z`), & G/L Post (`R09801`):**
  - https://docs.oracle.com/en/applications/jd-edwards/financials/9.2/eoaga/defaults-p0911.html
  - https://docs.oracle.com/en/applications/jd-edwards/financials/9.2/eoaga/general-accounting-implementation-guide.pdf
  - https://docs.oracle.com/en/applications/jd-edwards/financials/9.2/eoaga/required-fields-1.html
  - https://docs.oracle.com/en/applications/jd-edwards/financials/9.2/eoaga/understanding-journal-entry-batch-processing.html
  - https://docs.oracle.com/en/applications/jd-edwards/financials/9.2/eoaff/reviewing-the-general-ledger-post-report.html
- **Submitted Jobs (`WSJ` / `F986110`) & Media Object File Storage:**
  - https://docs.oracle.com/en/applications/jd-edwards/reporting-analytics/9.2.x/eotbv/submitted-jobs.html
  - https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotra/uploading-media-object-files-to-database-release-9-2-1.html

#### CNC, Environments, OMW, UDOs & Security (`[Oracle]`)
- **Environments, Path Codes & Required Data Source Types:**
  - https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsa/understanding-environments-1.html
  - https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsa/required-data-source-types.html
- **OMW Statuses & Promoting Objects to a Package via Web OMW:**
  - https://docs.oracle.com/en/applications/jd-edwards/change-management/9.2.x/eotpp/omw-project-search-select.html
  - https://docs.oracle.com/en/applications/jd-edwards/obe-promoting-objects-to-package-through-web-object-management-workbench/
- **UDO Statuses, Publishing & UDO View Security (`P98220U`):**
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotpr/understanding-udo-statuses.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotpr/publishing-udos.html
  - https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsc/managing-udo-view-security-from-p98220u.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotjt/importing-ux-one-content.html
- **Release 26 Overview (LearnJDE):** https://docs.oracle.com/cd/E84502_01/learnjde/release26.html

#### AIS REST APIs & Orchestrator (`[Oracle]`)
- **AIS REST Endpoints, Data Service & Authentication:**
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/rest-api/rest-endpoints.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/rest-api/op-v2-dataservice-post.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/rest-api/Authentication.html
  - https://docs.oracle.com/en/applications/jd-edwards/interoperability/9.2.x/eoiis/overview-1.html
- **Orchestrator Service, Discovery & Scheduler APIs:**
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/rest-api/api-orchestrator-service.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/rest-api/api-orchestration-discovery-service.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/rest-api/api-scheduler-service.html
- **Orchestrator Studio — Service Requests, Input/Response Formats, UDOs, Debugger & Monitor:**
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotot/understanding-service-requests-2.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotos/supported-input-message-formats.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotos/defining-orchestration-response-messages-tools-release-9-2-5-4.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotos/user-defined-object-udo-features-in-the-orchestrator-studio.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotos/debug-orchestration-features.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotnc/documentation-updates-for-enterpriseone-tools-9-2-4-3.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotos/understanding-the-enterpriseone-orchestrator-monitor.html

#### Classic EnterpriseOne Pages & Security (`[Oracle]`)
- **Classic Pages Overview & Creation:**
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotpr/classic-enterpriseone-pages-overview.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotpr/creating-a-classic-enterpriseone-page.html
- **Upload Rules, Inclusion Lists, AIS Call APIs, Keep JAS Session Open & CSP:**
  - https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsc/user-defined-inclusion-list.html
  - https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsc/additional-rules-and-restrictions-for-uploading-files.html
  - https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotjt/ais-call-apis.html
  - https://docs.oracle.com/en/applications/jd-edwards/interoperability/9.2.x/eoiis/configuring-the-keep-jas-session-open-setting-for-the-ais-server.html
  - https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsc/overviewcsp.html
  - https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsc/creating-a-csp-allowed-directive-and-scheme.html

#### Community & Deep-Dive Repository Docs
- **Quest Oracle Community:** https://questoraclecommunity.org/
- **Repository Deep Dives:** [JDE_CLASSIC_PAGES.md](./JDE_CLASSIC_PAGES.md) • [JDE_HOST_SURFACE.md](./JDE_HOST_SURFACE.md) • [JDE_ORCHESTRATOR_STUDIO_SURFACE.md](./JDE_ORCHESTRATOR_STUDIO_SURFACE.md) • [BA_WORKFLOWS.md](./BA_WORKFLOWS.md) • [ARCHITECTURE.md](./ARCHITECTURE.md) • [IGNITION_SETUP.md](./IGNITION_SETUP.md) • [ANDROID_BUILD_AND_DEVICE_GUIDE.md](./ANDROID_BUILD_AND_DEVICE_GUIDE.md) • [TESTING.md](./TESTING.md)
