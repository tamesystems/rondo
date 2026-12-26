# Orchestrator Studio UX spec

Implementation specification for Rondo's JDE Orchestrator Studio 9.2.26.2 workbench (landed across Waves OP1-A, OP1-B and OP1-C). It covers the flow canvas, the Start, Step and End inspectors, the mapping view, and the layout grammar for every component editor.

The goal is every native Orchestrator Studio 9.2.26.2 option, reachable faster than in Oracle's client. Oracle hides the orchestration contract behind radial icon rings and five-tab panels that cover the canvas, and gives no summary of what is configured until you open each one. Rondo shows the summary on the node, keeps one inspector open beside the canvas, and makes every option findable from one filter field.

## 0. How to read this spec

- **Binding:** layout, control choice, copy strings, states and the wire path each control edits. Implement these as written.
- **Codec-owned:** the UI never writes a wire key directly. Every control calls a typed updater exported by `@tamesystems/jde-orchestrator`, which patches the one native path named in the "Wire" column and nothing else (Commandments 12–15). If the updater for a control does not exist yet, the control ships read-only under "Kept as saved" (section 1.8). It never ships writing a flat shadow key.
- **Unconfirmed values:** section 8 lists enum values and key spellings the audit did not capture. Do not guess them. Read them from the fixtures first.
- **Evidence:** native field names come from the audit's `SHAPES.md` and `CLIENT-INDEX.md`. Screenshot numbers (for example "native 07") refer to the audit gallery listed in the parity plan.

Files touched by each wave:

| Wave | Files | Sections |
|---|---|---|
| OP1-A | `packages/rondo-orchestrator/src/FlowCanvas.tsx`, `OrchestratorPanels.tsx`, `WireMapper.tsx`, `wire-mapper.ts`, and the workbench grid in `OrchestratorStudio.tsx` | 1–5 |
| OP1-B | `ComponentEditorPanel.tsx`, `LogicExtensionEditor.tsx`, `GroovyCodeEditor.tsx` | 6.1–6.8 |
| OP1-C | `ComponentEditorPanel.tsx` | 6.9–6.14 |

No new `@tamesystems/rondo-ui` primitive is required. Everything below is built from the exports in `packages/rondo-ui/src/index.ts`.

---

## 1. Shared foundations

### 1.1 Workbench layout

The inspector is a persistent right dock. It never covers the canvas and never opens as a modal. Replace the fixed `296px` inspector column in `workbenchGrid` with two dock widths:

- **Standard:** `400px`. The default.
- **Wide:** `640px`. Toggled by an icon button in the inspector header (section 1.2). The choice is remembered for the session.

| Viewport | Grid | Notes |
|---|---|---|
| ≥ 1360px | `248px minmax(0, 1fr) 400px` | Wide dock leaves a 472px canvas |
| 900–1359px, including the 1000px Classic Page iframe | `minmax(0, 1fr) 400px` | Catalog rail is closed by default and opens over the canvas from the existing rail toggle (`zIndex.drawer`), so opening it never reflows the canvas. At 1000px: 600px canvas, 400px inspector. Wide dock: 360px canvas, 640px inspector |
| < 900px, including 640px CaféOne panes | `minmax(0, 1fr)` | The inspector renders inside `DetailDrawer`, opened by activating a node. Arrow-key focus alone does not open it |

Rules:

- The page never scrolls horizontally. Only the canvas stage and tables inside `ScrollingTable` scroll sideways.
- The canvas column never drops below 320px. If the wide dock would break that, the widen button is not rendered.
- The inspector header and filter field are sticky (`zIndex.sticky`). The body below scrolls, with a top and bottom scroll shadow when content is clipped (Commandment 40).
- Dock width changes do not animate. Nothing in the dock changes height after first paint except in response to a user action (Commandment 41).

### 1.2 Inspector shell

One shell, three bodies (Start, Step, End). Rename `renderStepInspector` to `renderInspector` and retire the `'step' | 'udo'` tab pair.

```
┌──────────────────────────────────────────────┐
│ ▶  Start                              ⤢   ✕  │  header, 44px
│ ⌕  Find an option                            │  filter, 32px control
├──────────────────────────────────────────────┤
│ ⌄ Inputs                      6 · 2 required │  open section
│   …section body…                             │
│ › Files                                      │
│ › Variables                                3 │
│ › System values                              │
│ › Values from steps                        4 │
│ › Run options              Stateful · Queued │
│ › Schedule                  Every 15 minutes │
└──────────────────────────────────────────────┘
```

**Header (44px, one row)**

- A 24px glyph disc: the same icon and tint as the selected node.
- Title in `typeScale.md`, weight 600: `Start`, `End`, or the step name. For a step, the plain type label follows in `typeScale.xs`, `color.textSecondary` (for example `Data request`). Both are on one baseline. There is no label above the title.
- Trailing icon buttons, each a `Button variant="ghost" size="sm"` with `ariaLabel` inside a `Tooltip align="end"`:
  - `maximize` / `minimize` with labels `Widen inspector` / `Narrow inspector`
  - `x` with label `Close inspector`. This clears the selection.

**Filter field**

- `TextInput type="search" size="sm"` with a leading `search` icon, `ariaLabel="Find an option"`, and the same words as its placeholder. The placeholder is the field's name, not an instruction.
- It matches against each option's label, hint, section title, wire key and keywords. Keywords include Oracle's own label for the option, so `fire and forget`, `fireAndForget` and `Don't wait` all find the same switch. It also matches row content such as input and output names.
- While the query is non-empty: every section with a match is forced open, non-matching controls and rows are hidden, and matched text is wrapped in `<mark>` styled `background: color.brandTintStrong; color: color.text`. A one-line count sits under the field, announced with `aria-live="polite"`: `4 matches`.
- No matches: `No options match “{query}”` and a `Button variant="ghost" size="sm"` labelled `Clear filter`.
- Keys: `/` focuses the field from the canvas or the inspector, unless focus is in a text control. `Escape` clears a non-empty query. A second `Escape` returns focus to the selected node.

**Option registry (single source of truth)**

Each inspector declares its options once, in a table in `OrchestratorPanels.tsx`:

```ts
interface InspectorOption {
  readonly id: string            // stable, used for DOM ids and tests
  readonly section: string
  readonly label: string         // the visible label, one line
  readonly hint?: string
  readonly keywords: readonly string[]
  readonly wirePath: string      // documentation and filter matching only
}
```

`START_OPTIONS`, `END_OPTIONS` and `STEP_OPTIONS` drive render order, the filter, and the copy tests. A control that is not in its registry is a defect (Commandment 5). Sections 3–5 list every entry.

**No selection**

`Escape` on the canvas clears the selection. The dock then shows the existing identity content from `renderUdoIdentityCard` (object ID, lifecycle, permissions, monitor link), restyled to section 1.3 with no card border. Opening an orchestration selects Start.

**Read-only**

When the orchestration is not reserved or the user cannot edit it, one `Banner tone="info"` sits under the filter field:

- Headline: `Reserve this orchestration to make changes`
- Action, only when `security.reserveAuthority` is true: `Button size="sm"` labelled `Reserve`
- Without reserve permission, the headline is `You can view this orchestration but not change it` and there is no action.

Controls stay visible and disabled so values remain readable. Add, remove and reorder buttons are not rendered. There is one banner per inspector, never one per section.

### 1.3 Inspector section

Sections are stacked disclosures, not tabs, so the filter can show matches from several sections at once and each collapsed header carries a summary. Add one helper, `renderInspectorSection`, and use it for every section in every inspector and component editor.

- **Header:** a full-width disclosure button, 36px tall (`density.rowHeight`), built on the existing `sectionToggleBtn` pattern with `aria-expanded` and `aria-controls`. Left: a `chevronRight` or `chevronDown` icon at 12px, then the title in `typeScale.sm`, weight 600. Right: the summary in `typeScale.xs`, `color.textSecondary`, `tabular-nums`.
- **Summary:** only non-zero facts, joined with ` · `. If there is nothing to say, the right side is empty. Never `0 inputs` (Commandment 34).
- **Separation:** a single `1px solid color.border` line above each header. No box, no background, no radius. The section body sits directly on the inspector surface with `12px` side padding and `8px 0 16px` vertical padding.
- **Open state:** remembered per inspector kind for the session. Defaults: Start opens Inputs, End opens Outputs, Step opens Mappings.

Do not use the `Section` primitive here. It is a card, and a card inside the dock is a nested box.

### 1.4 Row list

Inputs, variables, files, outputs, assertions, mappings, form actions, conditions and key lists all use one pattern. Add one helper, `renderRowList`.

- **Row:** 36px, a CSS grid, separated from the next row by `1px solid color.border`. No per-row box. A row is a summary. Activating it (click, `Enter` or `F2`) expands an editor directly beneath it. One row is open at a time per list.
- **Open row editor:** `background: color.surfaceSubtle`, `padding: 12px`, no border. Fields sit in a grid: one column at the standard dock width, two columns in the wide dock (`@container (min-width: 600px)`).
- **Row actions:** trailing 24px icon buttons, each a `Button variant="ghost" size="sm"` with `ariaLabel` and a `Tooltip`: `arrowUp` (`Move up`), `arrowDown` (`Move down`), `trash` (`Remove {thing}`, for example `Remove input`). They show on row hover, on `:focus-within`, on the open row, and always under `@media (hover: none)`. Order-insensitive lists omit the arrows.
- **Reorder:** `Alt+↑` and `Alt+↓` on a focused row. Drag uses `startDeclarativeDrag` from a grip region, with `user-select: none` on the row during the drag (Commandment 39).
- **Add:** one `Button variant="secondary" size="sm"` under the list, labelled with the exact thing: `Add input`, `Add variable`, `Add file`. Adding appends a row, opens it, and focuses its first field. `Enter` in the last field of a new row closes it and focuses the Add button, so a run of inputs can be typed without the mouse.
- **Empty:** one line in `typeScale.xs`, `color.textSecondary`, above the Add button. The text is specific to the list (given per section below).
- **Nesting:** child rows indent `16px` per level and carry a chevron disclosure. Indentation is the only nesting cue. No inner boxes.
- **Wide content:** any row list that needs more than the dock width is wrapped in `ScrollingTable`.

### 1.5 Which control for which choice

| The option is… | Use | Not |
|---|---|---|
| On or off | `SwitchField` with a visible label and, where the effect is not obvious, a `hint` | A bare checkbox, a raw toggle |
| One of two to five fixed choices | `SegmentedControl role="group"` with a hint line under it that describes the selected choice | Radio inputs, a select |
| One of many fixed choices | `SelectField`, or `Select size="sm"` inside a row | A raw `<select>` |
| A JD Edwards object, form, table, column, report or component | `LookupField` with `onSearch` (section 1.6) | A free-text field |
| Multi-select within a list or tree | `Checkbox`, with `indeterminate` on group headers | Switches in every row |
| Free text | `TextField`, `TextAreaField` | A raw `<input>` |
| A date literal | `DateField` | A raw date input |
| A pressed or selected card | `ToggleButton variant="card"` | A `<button aria-pressed>` |
| Status | `StatusBadge` (icon, label and tint together) | A colored dot, colored text |
| Something the user must know before acting | `Banner` | A tooltip-only explanation |

### 1.6 Component and value pickers

**Component picker.** Any control that binds a JD Edwards object uses `LookupField`. Each option's label is the object name, with the object ID after it in `font.mono`, and the stored value is the object ID (`omwObjectName`). The catalog has 175 IDs and 167 names, so two options can share a name. The ID is always shown, and the picker never deduplicates by name (Commandment 19). Lists are filtered by the user's role. When a lookup returns nothing, the field shows the hint `No {family} found for your role in {environment}`, not an invitation to create one.

**Value picker.** Any control that takes "a value from somewhere" (a mapping source, a default, a message variable, a condition operand) uses `Select` with `groups`, in this fixed group order: `Inputs`, `Variables`, `Values from earlier steps`, `Current row` (only while the step iterates), `System values`. Each option shows the name and its type. A reference that no longer resolves stays in the list as its own first option, labelled `{name} (missing)`, and the row gets a `StatusBadge tone="danger" icon="alert" label="Missing source"`. It is never silently replaced.

### 1.7 Live data states

Every panel that reads from JD Edwards (`getInputs`, `getStepInputs`, `getAvailableOutputs`, form specs, table columns) follows the same states. The saved document always renders first, and server data refines it.

| State | What shows |
|---|---|
| Checking | Saved rows render immediately. One reserved 20px status line under the section toolbar reads `Checking against JD Edwards…` with the `loader` icon. The line's height is reserved in every state, so nothing shifts |
| Current | Status line: `Matches JD Edwards as of {time}` |
| Stale reply | Discarded. A reply is applied only if its request key `(objectId, stepId, documentRevision)` still equals the current one |
| Failed | `Banner tone="warning"`. Headline: `Couldn't load this step's inputs from JD Edwards`. Guidance: `Showing the inputs saved in this orchestration. Inputs added to the component since then won't appear`. Action: `Try again`. The raw error is expandable on demand |
| Sample or offline client | `StatusBadge tone="neutral" icon="info" label="Sample data"` in the section header. Sample data is never presented as live (Commandment 28) |

### 1.8 Kept as saved

Each inspector and each component editor ends with a section titled `Kept as saved`. It lists every wire key present on the object that has no control in this release. Each row shows the key in `font.mono` and a one-line value preview, and expands to the raw JSON, read-only.

- Section hint: `These settings were made in Oracle's Studio. Rondo keeps them exactly as they are when you save`
- The section is rendered only when it has rows.
- This is what makes the parity claim honest. An option is either editable in Rondo or visibly preserved. It is never dropped and never half-edited.

### 1.9 Vocabulary

Keep Oracle's product nouns, because analysts search Oracle's documentation by them: orchestration, form request, data request, rule, connector, custom request, logic extension, watchlist, cross reference, white list, schedule, stateful, job queue. Inside Orchestrator Studio the noun for the object is "orchestration". "Service" stays the word on operator-facing Stack pages.

Translate internal and wire terms in every primary label:

| Never in a label | Write |
|---|---|
| UDO | component, or the family name |
| OMW ID, `omwObjectName` | Object ID |
| SREQ, service request | the family name (form request, data request…) |
| Fire and forget, `fireAndForget` | Don't wait for it to finish |
| Continue on error, abort | Continue to the next step, Stop the orchestration |
| Transformations | Mappings |
| Manipulate outputs | Output script |
| Iterate over | Repeat for each row in |
| UBE | report |
| BSFN | business function |
| BLOB, `crudOp` | file stored in a table; Read, Add, Replace, Delete |
| QBE | filter row |
| Table codes such as `F0101` as a label | The table description, with the code after it in `font.mono` |

Buttons name the action and its object: `Add input`, `Remove mapping`, `Open component`, `Copy example`, `Map 4 matching names`. Never `OK`, `Apply`, `Submit`, `Configure`.

---

## 2. Start and End nodes on the canvas

Oracle draws Start and End as bare circles. Their options appear as unlabeled icons in a ring only after a click (native 06, 19). In Rondo, Start and End are full nodes: selectable, keyboard reachable, and labelled with what is configured.

### 2.1 Selection model

Replace `selectedStepId` and `onSelectStep` on `FlowCanvasProps` with a discriminated selection. Start and End have no synthetic step ID, so nothing local can reach the wire (Commandment 15).

```ts
export type CanvasSelection =
  | { readonly kind: 'none' }
  | { readonly kind: 'start' }
  | { readonly kind: 'end' }
  | { readonly kind: 'step'; readonly stepId: string }

readonly selection: CanvasSelection
readonly onSelect: (next: CanvasSelection) => void
```

### 2.2 Terminal node anatomy

Steps are cards with `density.radiusCard` corners. Start and End are stadiums with `density.radiusPill` corners, the flowchart terminator shape. Shape tells the two roles apart before any text is read.

```
 ╭──────────────────────────────────────────────────────────────╮
 │ (▶) Start    6 inputs   2 required   3 arrays   Stateful  +2 │   40px
 ╰──────────────────────────────────────────────────────────────╯
                               │ (+)
 ┌──────────────────────────────────────────────────────────────┐
 │ step card                                                    │
 └──────────────────────────────────────────────────────────────┘
                               │ (+)
 ╭──────────────────────────────────────────────────────────────╮
 │ (✓) End      5 outputs   2 assertions   Returns a ZIP        │   40px
 ╰──────────────────────────────────────────────────────────────╯
```

- **Structure:** the same as `renderStepCard`. An `<article>` shell with `data-node="start"` or `data-node="end"`, holding one `ToggleButton variant="card"` as its whole body with `pressed={selected}`. Nothing else inside is interactive.
- **Size:** `min-height: 40px`, `width: 100%`, `max-width: 580px`. This matches `sequenceCol`, so both edges align with the step cards. Padding `0 16px 0 8px`, gap `8px`, a single row with no wrapping.
- **Surface:** `background: color.surface`, `border: 1px solid color.borderStrong`, `box-shadow: elevation.xs`.
- **Glyph disc:** a 24px circle, `background: color.brandTint`, with a 13px icon in `color.brand`. Start uses `play`. End uses `checkCircle`.
- **Title:** `Start` or `End`, `typeScale.sm`, weight 600, `color.text`. The End node's current `Complete` label changes to `End`.
- **Summary pills:** section 2.3. They are plain spans, not buttons, with no border and no hover state, so they do not read as separate controls.
- **Accessible name:** the title plus the full pill text, including pills folded into `+N`. Example: `aria-label="Start, 6 inputs, 2 required, 3 arrays, Stateful, Scheduled, Monitored"`.
- **No edit controls:** terminals have no move, delete, drag or breakpoint buttons. Do not render disabled versions.

### 2.3 Summary pills

**Style.** `height: 20px`, `padding: 0 8px`, `border-radius: density.radiusPill`, `background: color.surfaceSubtle`, `color: color.textSecondary`, `font-size: typeScale.xxs`, weight 600, `font-variant-numeric: tabular-nums`, `white-space: nowrap`.

**Rules.**

- A pill renders only when its count is above zero or its flag is on. There is no `0 files` and no `0 assertions` (Commandment 34).
- Pills appear in the priority order below. Show at most five, or at most three when the node is narrower than 480px (`@container`). The remainder fold into a final `+N` pill.
- When no pill qualifies, show one muted line in the pill position instead: `Takes no inputs` on Start, `No outputs selected` on End.
- Use `plural` from `@tamesystems/rondo-ui` for the nouns. Do not hand-write `input{n === 1 ? '' : 's'}`.
- A pill that reports a problem is a `StatusBadge`, so it carries an icon and tint as well as text.

**Start pills, in priority order**

| Pill | Shows when |
|---|---|
| `{n} inputs` | `inputTypes` has entries |
| `{n} required` | any input has `required` true |
| `{n} arrays` | any input has child fields in `array` |
| `Files required`, otherwise `Accepts files` | `fileInput` accepts files; the first form when files are required |
| `{n} variables` | `variableTypes` has entries |
| `JDE Standard` | `inputFormat` is the JDE Standard value. Generic shows no pill |
| `Stateful` | `stateful` is true |
| `Scheduled` | `scheduleUDOName` is set |
| `Monitored` | `monitoringLevel` has entries |
| `Queued` | `jobQueue` is not the default queue |

**End pills, in priority order**

| Pill | Shows when |
|---|---|
| `StatusBadge tone="danger" icon="alert" label="{n} missing"` | an output or assertion references a step or field that no longer exists |
| `{n} outputs` | `extractEffectiveOrchestrationOutputs(doc)` has entries |
| `{n} assertions` | `assertions` has enabled entries |
| `Output script` | an output script is defined |
| `Custom messages` | a success, warning or error message has text |
| `Returns a file` or `Returns a ZIP` | `fileOutput` selects single-file or ZIP mode |

**Step card pills.** Apply the same grammar to `renderStepCard` in this wave. The current meta row prints `{n} mappings` even at zero. Change it to non-zero only, and add:

| Pill | Shows when |
|---|---|
| `StatusBadge tone="warning" icon="alert" label="Choose a component"` | the step has no bound object ID |
| `StatusBadge tone="danger" icon="alert" label="{n} unmapped"` | required inputs with no source and no default |
| `{n} mappings` | the step has mappings |
| `Repeats per row` | `iterateOver` is set |
| `StatusBadge tone="warning" icon="alert" label="Continues on error"` | `continueOnError` is true |
| `Doesn't wait` | `fireAndForget` is true |

### 2.4 States

| State | Treatment |
|---|---|
| Rest | As in 2.2 |
| Hover | `border-color: color.brand` |
| Selected | `border-color: color.brand; box-shadow: 0 0 0 2px color.brandTint`, and `aria-pressed="true"` through `ToggleButton`. Identical to `stepCardSelected` |
| Keyboard focus | `outline: 2px solid color.focus; outline-offset: 2px`. It is drawn outside the selection ring, so a node can be selected and focused at once and both are visible |
| Lineage highlight active | A terminal is dimmed to `opacity: 0.42` like other nodes, unless it produces or consumes the highlighted variable |
| Dry-run trace | Start and End take `border-color: color.success` when the trace entered or completed |
| `forced-colors: active` | `border: 1px solid CanvasText`; selected adds `outline: 2px solid Highlight`. Pills become `border: 1px solid CanvasText` with no fill |

Selection is never shown by color alone. The pressed state, the open inspector and its matching title all confirm it.

### 2.5 Keyboard

The canvas is one tab stop with a roving `tabindex`. Node order is: Start, then each step in document order (a rule, then its True branch, then its False branch), then End.

| Key | Action |
|---|---|
| `↓` / `↑` | Focus the next or previous node |
| `→` on a rule | Focus the first step of the True branch. A second `→` moves to the False branch |
| `←` inside a branch | Focus the parent rule |
| `Home` / `End` | Focus Start / End |
| `Enter` or `Space` | Select the focused node. Focus stays on the node |
| `Tab` | Leave the canvas for the inspector's filter field |
| `Escape` | Clear the selection. In the inspector, see 1.2 |
| `/` | Focus the inspector filter |
| `+` or `Insert` | Open the insert palette on the edge after the focused node (not on End) |
| `Alt+↑` / `Alt+↓` | Move the focused step. No effect on Start and End |
| `Delete` | Remove the focused step after confirmation. No effect on Start and End |

Selection follows activation, not focus, so arrowing across a long flow does not rebuild the inspector at every node. After a step is deleted, focus moves to the previous node. After the inspector closes, focus returns to the node that was selected.

### 2.6 Edges and the empty flow

- The edge after Start and the edge before End keep their `+` insert buttons.
- When there are no steps, the stage between Start and End shows one line, `No steps yet`, and a `Button variant="primary" size="sm"` labelled `Add the first step`, which opens the insert palette. This replaces `No steps defined in this component metadata.`

---

## 3. Start inspector

Oracle splits this across a five-tab panel and two more ring icons (native 06–13), each replacing the canvas. Rondo puts all seven areas in one filterable column, with a summary on every collapsed header.

Sections, in order: **Inputs**, **Files**, **Variables**, **System values**, **Values from steps**, **Run options**, **Schedule**, **Kept as saved**.

### 3.1 Inputs

Header summary: `{n} · {r} required`, each part only when non-zero.

**Input format.** First control in the section.

- `SegmentedControl role="group"` with `ariaLabel="Input format"` and two options, `Generic` and `JDE Standard`. Wire: `inputFormat`.
- Hint under it, for the selected choice:
  - Generic: `Callers send each input as a plain name and value`
  - JDE Standard: `Callers send inputs as an EnterpriseOne name and value list`
- Next to it, a `Button variant="ghost" size="sm"` labelled `View example request` (with `ariaExpanded`). It opens an inline block under the control showing the request body for the selected format, in `font.mono`, with a `Copy example` button. It is generated from the current inputs and updates as they change.

**Input rows.** Row list (section 1.4), wire `inputTypes[]`. Row order is the wire order.

Row summary columns:

| Dock | Columns |
|---|---|
| Standard (400px) | Name · type in `typeScale.xs` muted · a `Required` text mark, only when required |
| Wide (640px) | Name · Type · Default · Required |

Open row editor:

| Label | Control | Wire (`inputTypes[]`) | Notes |
|---|---|---|---|
| Name | `TextField` | `.name` | Focused when a row is added. Error: `Another input is already named {name}`. A new row's name is the first unused `Input_{n}`, never `length + 1` |
| Display name | `TextField` | `.displayName` | Optional |
| Type | `SelectField` | `.type` | Options come from one table in `@tamesystems/jde-orchestrator`. Each shows a plain label and the wire value after it in `font.mono` |
| Date format | `SelectField` | the raw date `.type` string, and `.dateFormat` where the object uses it | Only for date types. The exact saved spelling, such as `Date - MM/dd/yyyy`, is kept (Commandment 14). Hint: `How callers must write this date` |
| Required | `SwitchField` | `.required` | Explicit `false` stays `false` on the wire |
| Default value | `TextField` | `.defaultValue` | Disabled while a special default is chosen. An empty string and an absent default are different and both are kept |
| Special default | `SelectField` | `.defaultValueCode` | Only when the type offers special values. First option `None` |
| Use blank as the default | `SwitchField` | `.useBlankDefault` | |

A type value on a loaded object that is not in the table is shown as saved, with the hint `Type kept as saved in Oracle's Studio`, and is not rewritten.

**Arrays.** Choosing the array type turns the row into a parent (native 51).

- Child fields render as nested rows, indented 16px. Wire: `inputTypes[].array[]`. A child has Name, Display name, Type, Required and Use blank as the default.
- Under the children: `Button variant="ghost" size="sm"` labelled `Add field to {array name}`.
- The parent's open editor has a `Default rows` block: a small grid with one column per child field and one row per default item, plus `Add default row`. It writes through the codec to the native default-array location (section 8). Until that location is confirmed, default rows are listed under Kept as saved.
- Parent summary: `{name} · array of {n} fields`, plus ` · {d} default rows` only when above zero.

Empty list: `This orchestration takes no inputs`.

### 3.2 Files

Header summary: `Files required`, `Accepts files`, or empty. Wire: `fileInput`. Native 08 and 48.

| Label | Control | Wire (`fileInput`) | Notes |
|---|---|---|---|
| Files | `SegmentedControl role="group"`: `None`, `Individual files`, `Array of files` | `.acceptingFiles`, `.fileProcessing`, `.arrayProcessing` | Hint per choice: `Callers send no files` / `Each file is described on its own row below` / `All files arrive as one array` |
| Overwrite existing files | `SwitchField` | `.overwriteFile` | Shown unless Files is None |
| Keep temporary files | `SwitchField` | `.keepTempFiles` | Hint: `Leaves uploaded files on the server after the run` |
| Array name | `TextField` | `.arrayName` | Array mode |
| Content type | `SelectField` | `.arrayContentType` | Array mode |
| Files are required | `SwitchField` | `.fileInputsRequired`, `.required` | Array mode |

Individual mode adds a row list, wire `fileInput.fileList[]`:

| Label | Control | Wire (`fileList[]`) | Notes |
|---|---|---|---|
| File name pattern | `TextField` | `.fileNamePattern` | Hint, visible under the field: `Use * to match any characters, for example *.csv` |
| Content type | `SelectField` | `.contentType` | |
| Save the file name to | `TextField` | `.variableName` | Hint: `A variable later steps can read` |
| Required | `SwitchField` | `.required` | |

Row summary: pattern · content type · `Required` mark. Add button: `Add file`. Empty: `No files described yet`.

Native 48 also shows a File name override column. Its wire key was not captured, so it stays under Kept as saved until section 8 is resolved.

### 3.3 Variables

Header summary: `{n}`. Wire: `variableTypes[]`. Native 09. Row list with Name (`TextField`), Type (`SelectField`, the same type table as inputs) and Default value (`TextField`). Row summary: name · type · default. Add button: `Add variable`. Empty: `No variables yet`. Removing a variable that a mapping, message or assertion uses is confirmed in a `ModalDialog` that lists where it is used, with the buttons `Remove variable` and `Keep variable`.

### 3.4 System values

A read-only reference, with no header summary. Native 10. A two-column table, Value and Type, from one constant table in `@tamesystems/jde-orchestrator`. The eleven native rows: User's Address Book Number, User's Name, User ID, User ID Long, System Date, System Time, Orchestration Input, Environment, Orchestration Name, Orchestration ID, User's Language. Section hint: `JD Edwards fills these in on every run. Use them in mappings, messages and outputs`. There are no edit controls, so nothing here looks editable (Commandment 38).

### 3.5 Values from steps

A read-only reference. Header summary: `{n}`. Native 11. Columns: Value, Step, Type. Activating a row selects the step that produces the value. Data comes from `getAvailableOutputs`, following the states in 1.7. Empty: `No step produces a value yet`.

### 3.6 Run options

Header summary: any of `Stateful`, `Queued`, `Monitored`, joined with ` · `. Native 12. Two groups, each under a plain label in `typeScale.sm` weight 600, sentence case, separated by `16px` of space with no divider.

**How it runs**

| Label | Control | Wire | Notes |
|---|---|---|---|
| Job queue | `SelectField` | `jobQueue` | Options from section 8. Hint: `Default runs immediately. A queue runs it in the background` |
| Queue scope | `SelectField` | `jobQueue` (scope variant) | Disabled while the queue is Default, with the hint `Choose a job queue first` |
| Stateful | `SwitchField` | `stateful` | Hint: `Lets this orchestration pause and resume later. Required for Pause steps` |
| Require a step ID to resume | `SwitchField` | `requireStepId` | Only when Stateful is on |
| Stateful version | read-only text | `statefulVersion`, `publicStatefulVersion` | Only when Stateful is on. Shown, never typed |

**Monitoring.** Four switches (wire `monitoringLevel[]`):

- `Orchestration details`
- `Orchestration input and output`
- `Step details`
- `Step input and output`

Group hint: `Records each run in Orchestrator Monitor. Input and output monitoring stores the data that was sent`.

When any of the four is on, three more controls appear under them:

| Label | Control | Wire |
|---|---|---|
| Start monitoring as soon as this is saved | `SwitchField` | `monitorOnStart` |
| Environments | `SegmentedControl role="group"`: `All`, `Chosen`. Chosen reveals a list of `Checkbox` rows | `monitorAllEnvironments`, `monitorEnvironments[]` |
| Users | `SegmentedControl role="group"`: `All`, `Chosen`. Chosen reveals a `LookupField` and a list of the chosen users | `monitorAllUsers`, `monitorUsers[]` |

### 3.7 Schedule

Header summary: the schedule's plain description, for example `Every 15 minutes`, or empty. Native 13.

| Label | Control | Wire | Notes |
|---|---|---|---|
| Schedule | `LookupField` over schedule components (section 1.6) | `scheduleUDOName`, `scheduleName` | Beside the field: `Open schedule` and `Remove schedule`, both `Button variant="ghost" size="sm"`, shown only when a schedule is set |
| Input values for scheduled runs | A row list with one row per orchestration input: input name, then a `TextField` | `scheduleInput` | Only when a schedule is set and the orchestration has inputs |

Always visible in this section: `Banner tone="info"` with the headline `Attaching a schedule does not start a job` and the guidance `Start and stop scheduled jobs in Scheduler`.

---

## 4. End inspector

Oracle: a five-tab panel that covers the canvas (native 14–18). Rondo: one column with six sections.

Sections, in order: **Outputs**, **Assertions**, **Output script**, **Response messages**, **File output**, **Kept as saved**.

### 4.1 Outputs

Header summary: `{n} returned`, plus ` · {m} missing` in `color.dangerText` with the `alert` icon when above zero.

**Toolbar (one row)**

- `FilterBar label="Show"` with the options `All` and `Returned`. Pass a `count` only when it is above zero.
- `Button variant="ghost" size="sm"` labelled `View example response` (`ariaExpanded`). It opens an inline `font.mono` block with `Copy example`. Wire: `exampleOutput`.

**Empty dates.** `SwitchField` labelled `Return empty dates as text`. Wire: `nullDateAsString`. Hint: `Sends an empty date as "" instead of null`. Oracle places this option on the Outputs tab, so it lives here and not in Start.

**Outputs tree.** A nested row list (section 1.4) inside `ScrollingTable`. Every row comes from a native structure. Nothing is invented for objects that have no mappings.

| Level | Rows | Wire |
|---|---|---|
| Group | `System values`, `Inputs`, `Variables` | `systemValuesToOutputMappings`, `inputsToOutputMappings`, `variablesToOutputMappings` |
| Group | One per step that produces values: type icon, step name, plain type label | `orchestrationSteps[].outputMappings` |
| Form | One per form inside a step: form title, with the form index in `font.mono` | `.formOutputMappings[]` (`formIndex`, `name`) |
| Field | One per form field | `.formOutputMappings[].outputMappings[]` (`id`, `name`, `type`) |
| Grid | One per grid | `.formOutputMappings[].gridOutputMappings[]` |
| Column | One per grid column | `.gridOutputMappings[].outputMappings[]` (`id`, `name`, `type`) |
| Rule result | One per rule that returns its result | `.ruleOutputMapping` (`id`, `name`, `type`) |

Row anatomy, left to right:

1. `Checkbox`. Checked means returned. Group, form and grid rows use `indeterminate` when some children are checked. Toggling a parent toggles all of its children. This replaces Oracle's single global Select All switch.
2. Name, with the field ID in `font.mono`, `typeScale.xxs` after it.
3. Output name: an inline `TextInput size="xs"`, enabled only when the row is checked. It holds the name callers receive. Hint in the column header tooltip: `Leave as is to use the field's own name`.
4. Type, `typeScale.xs`, muted.

Columns by dock width: the standard dock shows 1–2, and the output name moves into the open row editor. The wide dock shows all four.

Keys inside the tree: `→` expands, `←` collapses or moves to the parent, `Space` toggles the checkbox.

**Grid options.** Opening a grid row shows:

| Label | Control | Wire | Notes |
|---|---|---|---|
| Return every row | `SwitchField` | the grid's all-rows flag (section 8) | |
| Return rows only | `SwitchField` | `rowsOnly` | Hint: `Leaves out the grid's summary and paging details` |
| Save the rows to a file | `SwitchField` | `outputToFile` | Reveals the four controls below |
| File name | `TextField` | `outputFileName` | |
| File type | `SelectField` | `outputType`, with `csvDelimiter` for CSV | |
| Keep temporary files · Overwrite existing files | `SwitchField` ×2 | `keepTempFiles`, `overwriteFile` | |
| Leave the rows out of the response | `SwitchField` | `removeRowsetFromResponse` | |

**Missing sources.** An output whose step, form or field no longer exists keeps its row, with a `StatusBadge tone="danger" icon="alert" label="Missing source"` and one trailing action, `Remove from outputs`. It is never removed automatically.

**Steps that do not wait.** A step with `fireAndForget` on shows its group with no children and the muted line `This step doesn't wait, so it returns nothing`.

Empty: `No step produces a value yet. Add a step, then choose what to return`.

### 4.2 Assertions

Header summary: `{n}`. Native 15. Wire: `assertions`.

Section hint: `Checks the response when this orchestration is tested. A failed assertion marks the test as failed`.

Row list, one row per assertion. Row summary reads as a sentence: `{output} {operator} {expected}`, for example `Count is greater than 0`. A `Checkbox` at the start of the row enables or disables the assertion without deleting it.

Open row editor:

| Label | Control | Notes |
|---|---|---|
| Check | Value picker over the outputs tree | |
| Operator | `SelectField` | Options depend on the output's type. `Is between` shows two expected values |
| Compare with | `SegmentedControl role="group"`: `Fixed value`, `Variable`, `System value` | Then a typed field (`TextField`, number field or `DateField`) or a value picker |
| Relative date | A sign select, a number field and a unit select on one line | Date outputs only. Native state names: `datePlusMinus`, `dateQty`, `dateType` |
| Rows | `SegmentedControl role="group"`: `First row`, `Every row` | Grid columns only |

The wire shape of one assertion entry was not captured (section 8). Until the codec round-trips it, this section renders existing assertions as read-only rows with the line `Assertions are kept as saved. Editing them here arrives in a later release`, and shows no Add button (Commandment 18).

Empty, once editable: `No assertions yet`. Add button: `Add assertion`.

### 4.3 Output script

Header summary: the language name when a script exists, otherwise empty. Native 16. Wire: `scriptLanguage` and the output script body (`groovyOutputScript` in the native encoder).

- Section hint: `Runs on the server after the last step and can reshape the response before it is returned`
- `SelectField` labelled `Language`: `Groovy`, `JRuby`, `Jython`. Each option's label states availability, for example `Groovy (not installed on this server)`. Availability comes from `/jderest/v2/defaultconfig`.
- **Availability notice.** When the selected language is not installed, a `Banner tone="warning"` sits above the editor. Headline: `{Language} is not installed on this server`. Guidance: `This script will fail when the orchestration runs. Ask an administrator to install {Language}, or switch to {an installed language}`. When availability could not be read: `Banner tone="info"` with the headline `Couldn't check which script languages this server supports`.
- The editor is `GroovyCodeEditor`. This is a separate script from a custom request's script. It must not share state with it.
- `Button variant="secondary" size="sm"` labelled `Insert the {Language} template`. When the editor has content, it first asks in a `ModalDialog`: `Replace the current script?` with `Replace script` and `Keep script`.

### 4.4 Response messages

Header summary: `Custom messages` when any message has text, otherwise empty. Native 17.

Three stacked blocks. Each has a switch, a text area, and an insert control on the text area's label row:

| Block | Switch (wire) | Text (wire) | Text hint |
|---|---|---|---|
| Success | `Include a success message` (`includeMessage`) | `message` | `Shown when every step succeeds` |
| Warning | `Include a warning message` (`includeWarningMessage`) | `warningMessage` | `Leave blank to use the warning JD Edwards generates` |
| Error | `Include an error message` (`includeErrorMessage`) | `errorMessage` | `Leave blank to use the error JD Edwards generates` |

- The text area is a `TextAreaField rows={3}`, disabled while its switch is off.
- Insert control: a `Select size="xs"` with `resetAfterChange` and the placeholder `Insert a value`, using the value picker groups. Choosing an option inserts the reference at the caret.
- Oracle shows the "system generated" default only as placeholder text. Here it is a persistent hint (Commandment 57).

Then one group labelled `Include in every response`, with three `SwitchField`s on one wrapping row: `Status` (`includeStatus`), `Timestamp` (`includeTimestamp`), `Server run time` (`includeExecutionTime`).

### 4.5 File output

Header summary: `Single file`, `ZIP`, or empty. Native 18 and 49. Wire: `fileOutput`.

`SegmentedControl role="group"` with `ariaLabel="Response type"`: `JSON`, `Single file`, `ZIP file`. Wire: `fileOutput.isZipOutput`, `fileOutput.useResponseBytes`.

| Choice | Hint | Revealed controls |
|---|---|---|
| JSON | `Callers receive the outputs as JSON` | None |
| Single file | `Callers receive one file in place of JSON` | `File from`: a value picker limited to file variables (`orchOutputFiles[].variable`) |
| ZIP file | `Callers receive one ZIP that contains every file below` | A row list of files (`orchOutputFiles[]`). Each row has `File from` (`.variable`) and `This is an array of files` (`SwitchField`, `.useArray`, revealing `.arrayName`). Add button: `Add file`. Then `SwitchField` labelled `Add the JSON outputs to the ZIP` (`includeJSONOutputFile`) |

Switching away from a mode that has files configured asks in a `ModalDialog`: `Switch to {choice}? The {n} files listed here will be removed`, with the buttons `Switch to {choice}` and `Keep {current choice}`.

---

## 5. Step inspector, insert palette and mapping

Oracle: a four-icon ring per step (native 19). Mappings and error handling each open a panel that covers the canvas (native 20, 21).

Sections, in order: **Step**, **Mappings**, **Run behavior**, **If this step fails**, **Kept as saved**.

### 5.1 Insert palette

Replace `QUICK_INSERT_TYPES` and `inlineInsertBar` with one grouped, searchable palette. It covers all 8 native step types, all 8 service request subtypes, the While loop and Pause: 16 entries. Every insert goes through `toNativeStepDiscriminator`. No UI-only kind reaches the wire (Commandment 16).

| Group | Entry | Description line | Native `type` (+ `subType`) | Icon |
|---|---|---|---|---|
| Work with JD Edwards | Form request | Open an application form and read or enter values | `ServiceRequest` + `FORM_REQUEST` | `layout` |
| | Data request | Read rows from a table or business view | `ServiceRequest` + `DATA_REQUEST` | `database` |
| | Report | Run a report or fetch its output | `ServiceRequest` + `REPORT` | `printer` |
| | Attachments | Read or change attachments and stored files | `ServiceRequest` + `ATTACHMENTS` | `file` |
| | Watchlist | Read a watchlist's count and thresholds | `ServiceRequest` + `WATCHLISTS` | `activity` |
| Call something else | Connector | Call another orchestration, a REST service, a database or a file server | `ServiceRequest` + `CONNECTOR` | `link` |
| | Orchestration | Run another orchestration on this server | `Orchestration` | `flow` |
| | Custom request | Run a script or a business function | `ServiceRequest` + `CUSTOM` | `code` |
| | Logic extension | Run reusable logic | `LogicExtension` | `alignLeft` |
| Decide and repeat | Rule | Branch into True and False paths | `Rule` | `sliders` |
| | While loop | Repeat steps while a rule is true | `Rule` with loop settings | `rotate` |
| | Pause | Stop here until the orchestration is resumed | `Pause` | `clock` |
| Check and translate values | Cross reference | Translate a value between JD Edwards and another system | `CrossReference` | `columns` |
| | White list | Stop unless a value is on an approved list | `WhiteList` | `list` |
| Tell people | Message | Send an email or a work center message | `ServiceRequest` + `MESSAGE` | `mail` |
| | Notification | Send a notification to its subscribers | `Notification` | `send` |

**Behavior**

- Opened from an edge's `+` button (`ariaLabel="Add a step here"`, with `aria-expanded`) or with `+` / `Insert` on a focused node.
- A popover 320px wide with `max-height: 360px`, `zIndex.popover`, `elevation.md`, `density.radiusCard`. It opens below the edge and flips above when there is less than 360px of room, so it never clips inside the iframe. Below 480px of canvas width it renders inline under the edge at full width.
- Contents: a `TextInput type="search" size="sm"` with `ariaLabel="Find a step type"`, focused on open, then the grouped list built with `createListboxController` and `renderAccessibleListbox`. Each option is 40px: icon, label in `typeScale.sm` weight 600, description in `typeScale.xs` muted. Group labels are sentence case in `typeScale.xs` weight 600 `color.textSecondary`. They are list group headings (`role="group"` with `aria-label`), not decorative text.
- Typing filters across label, description and keywords (keywords include `SREQ`, `UBE`, `BSFN`, `XREF`, `NTF`, `LEX` so experts can type them). `↑` and `↓` move, `Enter` inserts, `Escape` closes and returns focus to the `+` button.
- **Insert is one action, not a wizard.** The step is added unbound and selected. The inspector opens with focus in the component picker. The card shows the `Choose a component` badge until it is bound. Saving is blocked by a lint error while any step is unbound: `Step {n} has no component. Choose one or remove the step`.
- **Pause** stays enabled when the orchestration is not stateful. After insert, the step inspector shows a `Banner tone="warning"` with the headline `Pause needs a stateful orchestration` and the action `Turn on Stateful`, which sets the switch in Start's run options.

### 5.2 Step

| Label | Control | Wire (step) | Notes |
|---|---|---|---|
| Step name | `TextField` | `.name` | |
| Component | Component picker (section 1.6), filtered to the family the step type calls | `.omwObjectName` | Replaces the free-text `Target UDO Name`. Beside it: `Button variant="ghost" size="sm"` labelled `Open component`, shown only when bound (Commandment 36) |
| About this component | read-only text | none | The bound component's own description. A step has no description key on the wire, so the current editable step Description field is removed |

Pause and While have no component picker. While shows a rule picker, labelled `Repeat while this rule is true`.

### 5.3 Mappings

Header summary: `{n} mapped`, plus ` · {u} unmapped` in `color.dangerText` with the `alert` icon when a required input has no source and no default.

The **mapping table** is the primary editor. It works with the keyboard alone, at every width, and is always present in the dock. The **wire view** (section 5.4) is the same data drawn with wires, opened on request.

**Direction.** The UI speaks only of **From** (a value available at this step) and **To** (an input of this step's component). On the wire a mapping is `{ input: <from>, output: <to>, defaultValue? }`. Only the codec touches those keys. UI code never names them and never reverses them (Commandment 20).

**Toolbar (one row, wraps)**

- `Button variant="secondary" size="sm"`: `Map {n} matching names`. Rendered only when `computeAutoWireMatches` finds unmapped inputs with a same-named source.
- `Button variant="secondary" size="sm"`: `Add {n} unmapped as orchestration inputs`. Rendered only when above zero. It creates one orchestration input per unmapped step input, with the same name and type, and maps it.
- `Button variant="ghost" size="sm"` with the `flow` icon: `Open wire view`.
- The reserved status line from section 1.7.

**Rows.** One row per input of the bound component, from `getStepInputs`, merged with the saved mappings. Row list (section 1.4), not reorderable.

Row summary:

| Dock | Line 1 | Line 2 |
|---|---|---|
| Standard (400px) | To: input name, type muted, and a `Required` mark when required · status badge at the right | From: the source name, with a scope icon |
| Wide (640px) | One line: To · Type · From · Default · Status | none |

Open row editor:

| Label | Control | Notes |
|---|---|---|
| From | Value picker (section 1.6) | Only values available at this step are listed. A `SwitchField` under it, `Show values that aren't available here`, lists the rest, disabled, each with its reason |
| Default value | `TextField` | Hint: `Used when the source is empty`. An empty string and no default are kept as different things. A default with no source is valid and is kept as a default-only mapping |
| Preview | read-only text | The value from the sample payload, labelled `Sample`, or from a recorded run, labelled `Recorded`. Omitted when neither exists |

**Status badge, one per row**

| Status | Badge |
|---|---|
| Has a source | `tone="success" icon="check" label="Mapped"` |
| Default only | `tone="neutral" icon="minusCircle" label="Uses default"` |
| Optional, nothing set | No badge |
| Required, nothing set | `tone="danger" icon="alert" label="Required"` |
| Source no longer exists | `tone="danger" icon="alert" label="Missing source"` |
| Source and input types differ | `tone="warning" icon="alert" label="Type differs"` |
| Input is new in the component since the last save | `tone="info" icon="info" label="New in component"` |
| Mapping targets an input the component no longer has | `tone="warning" icon="alert" label="No longer in component"`, with the trailing action `Remove mapping`. Never removed automatically |

**Local text transforms.** The current `TRANSFORM_OPTIONS` select (`trim()`, `UPPER`, …) has no verified native equivalent. Remove it from native orchestration steps. A saved source expression that already contains one is shown as saved and listed under Kept as saved.

Empty, when the component takes no inputs: `This component takes no inputs`.

### 5.4 Wire view: paired tables with wires

The wire view is two typed tables with wires drawn between their rows. It reuses `WireMapper`. Rename `renderSourceColumn` and `renderTargetColumn` to the two tables below.

```
┌ Available values ──────────────────────┐          ┌ Step inputs ────────────────────────────────────────┐
│ Value         Scope      Type  Sample  │          │ Input       Type  From         Default Status       │
│ ▸ Inputs                               │          │                                                     │
│   OrderNumber Input      Num   4471   ●┼──────────┼● OrderNo     Num   OrderNumber          Mapped      │
│   Branch      Input      Text  M30    ●┼─────┐    │● Company     Text               00001   Uses default│
│ ▸ Values from earlier steps            │     └────┼● BranchPlant Text  Branch               Mapped      │
│   Lines       Get lines  Rows  [12]   ○│          │● LineType    Text                       Required    │
└────────────────────────────────────────┘          └─────────────────────────────────────────────────────┘
```

**Left table: Available values**

| Column | Content |
|---|---|
| Value | Name, with its full path after it in `font.mono`, `typeScale.xxs` |
| Scope | Icon and text: `Input`, `Variable`, `System value`, `Current row`, `Error response`, or the producing step's name |
| Type | The native type. Datasets read `Rows`, arrays read `Array` |
| Sample | The sample or recorded value, truncated with an ellipsis, with the full value in a `Tooltip` |
| Where usable | Blank when usable at this step. Otherwise `True branch only`, `False branch only` or `Set by a later step`, and the row is disabled |

Rows are grouped by scope in the value picker's order. Each group header is a disclosure.

**Right table: Step inputs.** The same rows, columns and status badges as the wide mapping table in 5.3.

**Wiring**

- Pointer: drag from a value's handle to an input's handle. The existing bezier overlay draws the wire.
- Keyboard: focus a value row and press `Enter` to arm it. A `Banner tone="info"` reads `Choose a step input for {value}` with the action `Cancel`. Move to an input row and press `Enter` to connect. `Escape` cancels. `Delete` on a mapped input row removes its mapping.
- Hovering or focusing either end highlights the wire and both rows.
- A missing source draws its wire dashed in `color.danger`, ending at a `Missing source` row that stays at the top of the left table.

**Where it opens**

| Viewport | Placement |
|---|---|
| ≥ 1360px | The dock grows to `min(820px, 100% - 320px)`. The canvas stays visible beside it. A `Close wire view` button in the Mappings toolbar returns to the previous width |
| < 1360px, including 1000px | `ModalDialog size="xl"` titled `Map inputs for {step name}`, with a footer `Button variant="primary"` labelled `Close wire view`. Every edit is already applied, so there is nothing to confirm |

Inside the component, replace the viewport query `@media (min-width: 680px)` with `@container (min-width: 720px)`. Below that the wires are hidden and the two tables stack, values first. Both tables sit in `ScrollingTable`.

**Live sync**

| Call | Feeds | When |
|---|---|---|
| `orchestrator/getStepInputs` | Step inputs rows (names, types, required) | The step is selected, the bound component changes, or `Try again` is pressed |
| `orchestrator/getAvailableOutputs` | Values from earlier steps, the End outputs tree, Start's Values from steps | The step list or a binding changes |
| `orchestrator/getInputs` | The input list of a called orchestration or notification (orchestration steps, connector calls, failure handlers) | The called object changes |

All three follow the states and the stale-reply guard in section 1.7. A reply never overwrites an unsaved mapping. It only adds, flags or annotates rows.

### 5.5 Run behavior

Header summary: any of `Repeats per row`, `Doesn't wait`, `Raw response`, joined with ` · `.

| Label | Control | Wire (step) | Notes |
|---|---|---|---|
| Repeat for each row in | `SelectField`, first option `Don't repeat` | `.iterateOver` | Lists only datasets and arrays usable at this step, each with its kind (`Rows from {step}` or `Array input`). Hint: `Runs this step once per row. The row's fields appear under Current row in Mappings` |
| Don't wait for this step to finish | `SwitchField` | `.fireAndForget` | Hint: `The orchestration moves on immediately. Later steps and End can't use this step's values` |
| Return the raw response | `SwitchField` | `.includeRawOutput` | Hint: `Adds this step's full, unshaped response to the outputs` |
| Send all inputs as one object | `SwitchField` | `.allowInputObject` | Orchestration steps only. Beside it: `View example input` |
| Run up to | number `TextField` with `min={1}`, `max={server maximum}`, and the suffix text `at a time` | `.numberThreads` | Orchestration steps that repeat only. Hint: `This server allows up to {max}` (from `getStudioVersion`) |

While loop only:

| Label | Control | Wire | Notes |
|---|---|---|---|
| Stop after | number `TextField` with the suffix `repeats` | `whileLoopMaxIter` | Hint: `This server allows up to {max}` (from the `MaxWhileLoopIterations` setting) |
| Wait between repeats | number `TextField` with a visible unit suffix | `whileLoopWait` | Unit per section 8 |

Pause only: `Resume with`, a component picker over orchestrations (`resumingOrch`, `resumingOrchName`).

On the canvas a While loop renders as a rule card with a `While` pill and one lane labelled `Repeat`, with a return edge from the lane's last step to the rule. It has no False lane.

### 5.6 If this step fails

This panel carries exactly the native 9.2.26.2 options (native 21 and 52). **Remove** the `Auto-Retry on Failure` select and the free-text `Exception / Fallback Orchestration UDO` field. Neither has a verified native equivalent. A `retryCount` found on a loaded object is listed under Kept as saved and is never offered as a control.

Header summary: `Continues` when `continueOnError` is true, then ` · Runs {handler name}` when a handler is set. Empty for the default, which is stop with no handler.

| Label | Control | Wire (step) | Notes |
|---|---|---|---|
| If this step fails | `SegmentedControl role="group"`: `Stop the orchestration`, `Continue to the next step` | `.continueOnError` | Hint per choice: `No later step runs. Callers get the error` / `Later steps still run. The response reports this step's error` |
| Save the failed response to | `TextField` | `.errorResponseVariable` | Only when Continue is chosen. Hint: `A variable later steps can read` |
| Add to the error message | `TextAreaField rows={2}` | `.additionalErrorText` | Hint: `Added to the error callers receive` |
| Then run | `SegmentedControl role="group"`: `Nothing`, `An orchestration`, `A notification` | `.exceptionProcessType` | |
| Orchestration (or Notification) | Component picker | `.exceptionProcess`, `.exceptionProcessName` | Only when Then run is not Nothing. Beside it: `Open component` |
| Don't wait for it to finish | `SwitchField` | `.exProcFireAndForget` | Only when Then run is not Nothing |
| Its inputs | A mapping table with the same rows and editors as 5.3, fed by `getInputs` for the chosen object. The value picker adds the `Error response` scope | `.excInputs[]` | Only when the chosen object takes inputs |

Explicit `false` and empty-string values that came from the server are written back unchanged. The UI does not strip them when a control returns to its default.

---

## 6. Component editors (OP1-B and OP1-C)

### 6.1 Shared grammar

Every component editor is one surface built from the same five bands, top to bottom. Nothing sits in a card inside a card. Delete the bordered `cardBox` and `schemaBox` wrappers in `ComponentEditorPanel.tsx`.

1. **Notices.** `Banner`s that change what the user can do: runtime not installed, read-only, lookup failed. At most two, most serious first.
2. **Target band.** What the component points at (an application, a table, a connection, a report). Fields in the `fieldGrid` (`repeat(auto-fit, minmax(180px, 1fr))`) with `8px` gaps and no box.
3. **Mode control.** When the family has modes, one `SegmentedControl role="group"` directly under the target band, with a hint line for the selected mode.
4. **Work area.** A master and detail split: `minmax(240px, 320px) minmax(0, 1fr)`, with a single `1px solid color.border` divider between the panes. It stacks, master first, under `@container (max-width: 720px)`. The master is a row list (forms, conditions, statements, files). The detail edits the selected item. When the family has no list, the work area is a single column of sections (section 1.3).
5. **More options, then Kept as saved.** The remaining flags, in sections that start closed. Each header's summary names what is on: `Turbo mode · Stop on warnings`.

Rules for every editor:

- One codec per family. The editor calls that family's typed updaters and never the orchestration serializer (Commandment 17).
- Edits go to the real nested native path. The current flat fields (`left` / `right` on rules, root `scriptBody`, root form fields) are shadow writes and must go.
- A mode switch that would discard mode-specific settings asks first in a `ModalDialog`: `Switch to {mode}? {what will be removed}`, with the buttons `Switch to {mode}` and `Keep {current mode}`.
- Any action that calls JD Edwards (`Test connection`, `Preview rows`, `Send a test`) goes through the unified execution guard and names its target in the button or beside it: `Preview 10 rows from {environment}`.
- Families that cannot be saved faithfully yet open read-only with a `Banner tone="info"`: `{Family} can be viewed but not changed here yet`.

### 6.2 Form request

Wire: `serviceRequestSteps[]`, one entry per form, plus root flags. Native 25.

**Target band.** None at the root. Each form has its own target.

**Master: forms in run order.** Oracle uses a horizontal stepper and four buttons (First, Before, After, Last) to place a new form. Rondo uses an ordered list.

- Row: position number (`tabular-nums`), form title, application and form ID in `font.mono`, and `{n} actions` only when above zero.
- Under the list: `Add form`. The new form is inserted after the selected one. Reorder with drag or `Alt+↑` / `Alt+↓`. Remove with the row's `trash` button (`Remove form`).
- Empty: `No forms yet. Add the first form this request opens`.

**Detail: the selected form.** Three sections.

*Form*

| Label | Control | Wire (`serviceRequestSteps[]`) |
|---|---|---|
| Application | `LookupField` (`getFormList`) | `.appOID` |
| Form | `LookupField`, filtered by the application | `.appOID` |
| Version | `LookupField` (`getVersionList`) | `.version` |
| Form title | read-only text | `.formTitle` |

*Actions, in run order.* Row list, wire `.formActions[]`.

- Row summary reads as a sentence: `Set Package Name from Package_Name`, `Press Find`, `Select row 1`. The control ID follows in `font.mono`.
- Open row editor:

| Label | Control | Wire (`formActions[]`) | Notes |
|---|---|---|---|
| Control | `LookupField` over the form's controls (`getFormSpecs`), grouped: `Buttons and exits`, `Fields`, `Filter row`, `Grid columns` | `.controlID`, `.title`, `.type` | |
| Action | `SelectField` with plain verbs (`Set value`, `Set filter value`, `Press`, `Select row`, …), each with the native action name after it in `font.mono` | `.action` | Only the verbs valid for the chosen control's type are listed |
| Value | `SegmentedControl role="group"`: `From an input`, `Fixed value` | `.input`, or `.defaultValue` as a string or as `{ literalValue, value }` | Then a `TextField` for the input name or the literal. The shape the object already uses is kept |
| Save the result to | `TextField` | `.mappedTo` | |

- Add button: `Add action`. Empty: `This form runs no actions`.

*Returned values.* A list of the form's controls with a `Checkbox` per control and group, as in the End outputs tree, plus a variable name `TextInput size="xs"` on checked rows. Wire: the form's return control IDs and variables. Oracle's per-row warning icons become `StatusBadge`s with text.

Above 1100px of container width the form's controls also show as a third, searchable pane (300px) headed `Form controls`. Each row has two icon buttons with tooltips: `plus` (`Add an action for this control`) and `check` (`Return this control`). Below 1100px that pane is omitted and the two `LookupField`s above do the same job.

**Interconnects.** A section in the detail pane, `Values passed to the next form`, a row list on `.formInterconnects[]`.

**More options**

| Section | Label → wire |
|---|---|
| Request (root) | `Keep forms open between steps` → `appStack` · `Skip event rules` → `bypassER` · `Return values from every form` → `returnFromAllForms` |
| This form | `Skip the form service event` → `.bypassFormServiceEREvent` · `Run events asynchronously` → `.enableAsyncEvents` · `Turbo mode` → `.turboMode` · `Stop on warnings` → `.stopOnWarning` · `Force update` → `.forceUpdate` · `Leave out the summary row` → `.excludeSummaryRow` · `Repeat this form for each row of an array` → `.repeatingForm` |
| Rows and paging | `Rows per page` → `.pageSize` · `Most rows to return` → `.maxPageSize` · `Output type` → `.outputType` · `Saved query` → `.queryObjectName` |
| Caching | `Cache results` → `.allowCache` · `Cache for` → `.cacheTime` |

Acceptance shape: the audit's three-form sample must show three master rows carrying 4, 6 and 0 actions.

### 6.3 Data request

Wire: `serviceRequestSteps[].dataRequest`. Native 26.

**Target band**

| Label | Control | Wire (`dataRequest`) |
|---|---|---|
| Table or view | `LookupField`. Options show the description, then the code in `font.mono` | `.targetName`, `.targetType` |
| Use the view behind a form | `Button variant="ghost" size="sm"`, opens a form `LookupField` | sets the same two keys |
| Save the rows as | `TextField` | `.dataSetVariableName` |

**Mode control.** `SegmentedControl role="group"`: `Return rows`, `Summarize`. Wire: `.dataServiceType`. Hints: `Returns matching rows` / `Returns totals, counts and groups in place of rows`.

**Master: columns.** A searchable list of the target's columns from `getTableOrView`. Oracle puts six unlabeled icons on every column row. Rondo uses a checkbox and at most two labelled icon buttons.

| Mode | Row |
|---|---|
| Return rows | `Checkbox` (`Return this column`) · description · alias in `font.mono` · icon buttons `sliders` (`Add a filter on this column`) and `arrowDown` (`Sort by this column`) |
| Summarize | description · alias · icon buttons `hash` (`Total this column`), `rows` (`Group by this column`), `sliders` (`Add a filter on this column`) |

A `Checkbox` in the list header selects or clears every visible column. Wire for returned columns: `.returnControlIDs`.

**Detail: the request.** Sections, each a row list:

| Section | Rows and wire |
|---|---|
| Filters | First: `SegmentedControl role="group"` with `Match all` and `Match any` → `query.complexQuery[].query.matchType`. Rows → `.condition[]`: Column (`controlId`), Operator (`operator`), Value (`value[]`). `Is between` shows two values. The value is a fixed value or a value picker. Row summary is a sentence: `Employee ID equals Employee ID 1`. Then `SwitchField` labelled `Include filters whose value is empty` → `.includeEmptyQueryValues` |
| Sort order | Rows: column, then `SegmentedControl` with `Ascending` and `Descending` |
| Totals (Summarize only) | Rows → `aggregation.aggregations[]`: Column (`column`), Function (`aggregation`), result name. Then `SwitchField` labelled `Include a row count` → `.includeCount`, with `Save the count as` → `.countVariableName` |
| Group by (Summarize only) | Ordered rows of columns |
| Filter the totals (Summarize only) | The same row editor as Filters. This is Oracle's Having |

Above the detail sections: `Button variant="secondary" size="sm"` labelled `Preview 10 rows from {environment}`. The result shows in a `ScrollingTable` under the button, headed `Preview`, and makes no claim beyond what the server returned.

**More options.** `Rows per page` → `.pageSize` · `Most rows to return` → `.maxPageSize` · `Fetch the next page automatically` → `.enableNextPageProcessing` · `Cache results` → `.allowCache` · `Cache for` → `.cacheTime` · `Find on entry` → `query.autoFind` · `Clear before finding` → `query.autoClear` · `Output type` → `.outputType`.

### 6.4 Rule

Wire: `conditions[]`, `matchType`, and the script fields. Native 30.

**Mode control.** `SegmentedControl role="group"`: `Conditions`, `Script`.

**Conditions**

- `SegmentedControl role="group"`: `Match all`, `Match any` → `matchType`.
- Row list on `conditions[]`. Each row summary is a sentence: `Result equals True`. The compare type follows, muted.
- Open row editor, on one line in the wide layout:

| Label | Control | Wire (`conditions[]`) |
|---|---|---|
| Compare as | `SelectField`: Text, Number, Date, True or false | `.type` |
| First value | Value picker | `.value1.value` |
| Operator | `SelectField`, options by type | `.operator` |
| Second value is | `SegmentedControl role="group"`: `A fixed value`, `Another value` | `.value2.literalValue` |
| Second value | Typed by Compare as. Text: `TextField`. Number: number `TextField`. Date: `DateField`, or a special date select. True or false: `SegmentedControl` with `True` and `False`. Another value: the value picker | `.value2.value`, `.value2.type` |

- Add button: `Add condition`. Empty: `No conditions yet. A rule with no conditions is always true`.
- The editor reads and writes `value1.value` and `value2.{ literalValue, type, value }` only. The flat `left` and `right` fields are removed.

**Script.** Language `SelectField` (`scriptLanguage`), the runtime notice from 6.6, the code editor (`groovyMethod`), and an inputs row list (`attributesToSet[]`).

### 6.5 Connector

Wire: `serviceRequestSteps[].connectorRequest`. Native 39.

**Mode control.** The first control in the editor: `SegmentedControl role="group" fullWidth` with `ariaLabel="This connector calls"` and five options: `Orchestration`, `REST service`, `OpenAPI service`, `Database`, `File server`. Below 520px of container width it becomes a `SelectField` with the same options.

**Target band, all modes**

| Label | Control | Wire (`connectorRequest`) |
|---|---|---|
| Connection | `LookupField` over connections (`getSoftCodingList`), with `This server` first where the mode allows it | `.connectionKey`, `.connectionType` |
| Use the connection's sign-in | `SwitchField` | `.useConnectionSecurity` |
| Test | `Button variant="secondary" size="sm"`: `Test connection to {connection}` | Goes through the execution guard |

**Orchestration mode**

| Label | Control | Wire |
|---|---|---|
| Call | `SegmentedControl role="group"`: `An orchestration`, `A notification` | `.endpointType` |
| Orchestration (or Notification) | Component picker | `.endpointOMWObjectName`, `.endpoint` |
| Send all inputs as one object | `SwitchField` | `.inputFormat` |
| Don't wait for it to finish | `SwitchField` | `.fireAndForget` |
| Run up to … at a time | number `TextField` | `.numberThreads` |

Work area, two side-by-side row lists that stack under 720px:

- `Inputs to send` → `.inputs[]` (`name`, `value`), fed by `getInputs` for the chosen object.
- `Values to keep` → `.outputs[]` (`output`, `variableName`, `headerColumn`).

**REST service mode.** Sections:

| Section | Controls → wire |
|---|---|
| Request | Method `SelectField` → `.httpMethod` · Path, a row list of segments, each a fixed value or a value → `.pathing[]` · `Add to the path` → native `appendPath` / `pathExt` |
| Parameters | Row list: name, value → `.parameters[]` |
| Headers | Row list: name, value → `.headers[]` (`key`, `value`). A value the server returns masked is shown as `Hidden by the server` and is sent back untouched unless the user replaces it |
| Body | `SegmentedControl role="group"`: `None`, `JSON`, `Text`, `File`, `Multipart`. JSON and Text: `TextAreaField` in `font.mono` → `.jsoncontentBody`, `.messageBody`. File → `.binaryBody`. Multipart: a row list of parts → `.jsoncontentMulti` and the native additional parts |
| Response | `Values to keep` row list → `.outputs[]` · `Keep the status code` `SwitchField` → `.includeResponseStatus` · `Response headers to keep` row list → `.responseHeaders[]` · `Save the response to a file` → `.outputToFile`, with keep and overwrite switches → `.fileOutputKeepTempFiles`, `.fileOutputOverwriteFile` |
| Response script | Language → `.scriptLanguage`, the runtime notice from 6.6, the editor → `.groovyScript` · `Array columns` row list → `.arrayColumns[]` |

**OpenAPI service mode.** Two `LookupField`s, `Service definition` and `Operation`, then the same Request, Parameters, Headers, Body and Response sections, pre-filled from the chosen operation. Generated rows show a neutral `From the definition` badge.

**Database mode.** Sections: `Statement` (`TextAreaField` in `font.mono`), `Parameters` (row list), `Result columns` (row list). Two separate actions, never one:

- `Preview results from {connection}`: a read, shown under the button.
- A statement that changes data is never run from the editor. It runs only as part of an orchestration, through the execution guard. A `Banner tone="warning"` says so when the statement is not a read: `This statement changes data. It runs only when an orchestration calls this connector`.

**File server mode**

| Label | Control | Wire |
|---|---|---|
| Action | `SegmentedControl role="group"`: `Send a file`, `Receive a file`, `List a folder` | native `ftpType`, `.send` |
| Source file · Target file | `TextField` ×2 | native `sourceFileName`, `targetFileName` |
| Use the temporary folder | `SwitchField` | `.useTempLocation` |
| Remove the file after the transfer | `SwitchField` | `.removeFile` |
| The file is a CSV with a header row | `SwitchField` | `.csvHeaders` |

### 6.6 Custom request

Wire: `serviceRequestSteps[]`. Native 40–42.

**Mode control.** `SegmentedControl role="group"`: `Script`, `Business function`.

**Script mode**

- **Runtime notice.** The first thing in the editor when the chosen language is not installed (native 41): `Banner tone="warning"` with the headline `{Language} is not installed on this server` and the guidance `This request will fail when it runs. Ask an administrator to install {Language}, or switch to {an installed language}`. This is the same notice as section 4.3. Write it once and share it.
- Target band: Language `SelectField` → `.scriptLanguage`, each option stating availability.
- Work area: the code editor on the left (`GroovyCodeEditor`, → `.groovyMethod`). On the right, two row lists stacked: `Inputs` → `.attributesToSet[]` (`name`, `input`, `defaultValue.value`) and `Outputs` → `.outputs[]` (`output`, `variableName`, `headerColumn`). They stack under the editor below 720px.
- More options: `The input is a CSV with a header row` → `.csvHasHeaders`.

**Business function mode**

| Label | Control | Wire |
|---|---|---|
| Business function | `LookupField`. Options show the description, then the object name in `font.mono` | `.objectName`, `.functionName` |
| Data structure | read-only text | `.dataStructureName` |

Work area, two row lists:

- `Parameters` → `.bsfnInputs[]`. Each row: parameter name and ID (`name`, `controlID`), type (`type`), From (`input`), Default (`defaultValue`).
- `Values to keep` → `.bsfnReturnControls[]`: parameter (`controlID`, `title`, `type`), variable name (`variable`).

When the parameter list cannot be loaded, the saved rows still render, with the failed-lookup banner from section 1.7.

### 6.7 Message and Notification (separate editors)

These are two families with two codecs and two editors. Delete the shared `renderNotificationEditor`.

**Message.** Wire: `messageRequest.messageDetails.send_message_ext`. Native 34. A single column of sections:

| Section | Controls → wire |
|---|---|
| Recipients | Three row lists: `To`, `Cc`, `Bcc`. Each row: a recipient type `SelectField` and a value (a fixed address or a value picker) |
| Subject | `TextField` → `.subject`, with the `Insert a value` select from section 4.4 |
| Message | `SegmentedControl role="group"`: `Plain text`, `Rich text`, `Template` → `.msgAsRichText`, `.messageBodyAsRichText`. Then `TextAreaField rows={6}` → `.message_text`, or a template `LookupField` |
| Link to an application | Application, Form and Version `LookupField`s → `.shortcut.application`, `.form_name`, `.version`. Then a row list `Values to pass` → `.shortcut.formInterconnect.formInputs[]` (`id`, `value`) |
| Attachments | Row list |

**Notification.** Wire: root keys. Native 35.

- Target band: `Type` `SelectField` · `Run once for each subscriber` `SwitchField` → `oncePerSubscriber` · `Let subscribers change the inputs` `SwitchField` → native `allowSubscriberOverrides` · `Button variant="secondary" size="sm"` labelled `Send a test to me`, which goes through the execution guard.
- Sections in Oracle's order, each with a header summary. Oracle's five accordions give no summary until opened.

| Section | Header summary | Controls → wire |
|---|---|---|
| Inputs | `{n}` | The inputs row list from section 3.1 |
| Watchlist | The watchlist name | `LookupField` → `watchlistUDOName`, `watchlistName` |
| Rule | The rule name | Component picker, with `Open component` beside it |
| Message | The subject, truncated | Subject → `messageSubject` · Body → `messageBody` · Template → `ddTemplate` · Link to an application → `shortcut` · `Attach files to the email` → `attachments.includeBinaryInEmail` · More actions → `moreActions` |
| Schedule | The schedule description | `LookupField` → `scheduleUDOName`, `scheduleName`, with the banner from section 3.7 |
| Monitoring | `Monitored` | The monitoring group from section 3.6 |

### 6.8 Logic extension

Wire: `lexDefinition`, a JSON string, decoded and re-encoded by the codec. Native 36. Oracle renders the logic as a node canvas that is unreadable at its default zoom. Rondo renders it as an outline that reads top to bottom.

**Mode control.** `SegmentedControl role="tablist"` with four labelled tabs, where Oracle has four unlabeled icons: `Inputs and outputs` (`structure[]`), `Variables` (`variables[]`), `Logic` (`statements[]`), `Tests` (`testSuite[]`). Use `badge` for counts above zero.

A `StatusBadge` beside the tabs shows validity from `isValid`: `tone="success" icon="checkCircle" label="Valid"` or `tone="danger" icon="alert" label="Has errors"`.

**Logic tab: master and detail**

- **Master: the statement outline.** A nested row list. Each row has a line number (`tabular-nums`, muted), a type icon, and a one-line sentence built from the statement: `Set WhileLoop1 to "0"`, `If Status equals "A"`, `Repeat while Counter is less than 10`, `Read from Address Book Master`. Child statements indent 16px under their parent. `If` shows its `Otherwise if` and `Otherwise` branches as labelled child groups. Collapsed parents show `{n} statements`.
- `Add statement` opens a palette built like section 5.1, with the fourteen native types: Assignment, Array function, If else, Switch, While, Table I/O, Aggregation, Business function, Logic extension, Report, Workflow, Form control function, Error, Return. The statement is added after the selected row, inside the same parent.
- Reorder with drag or `Alt+↑` / `Alt+↓`. `Tab` and `Shift+Tab` on a focused row move it into or out of the preceding block.
- **Detail: the selected statement.** `Label` (`title`) and `Description` (`description`) `TextField`s, then a body specific to the type, built from the row list and the value picker. An assignment is a row list of `{target} ← {source}` rows.
- **Unsupported types.** A statement type with no detail body still shows in the outline, with its native type name, and its detail pane reads `This statement is kept as saved. Editing it here arrives in a later release`. It is never dropped, and editing a sibling never re-encodes it.

`Inputs and outputs` and `Variables` are row lists: name, type from the data dictionary lookup, direction (`In`, `Out`, `Both` → `ioType`), `Required`, and `Array`. Nested structures indent.

`Tests` is a row list of saved test cases with their inputs and expected values, read-only until its codec lands.

ID counters (`maxControlId`, `maxStructId`, `maxVarId`), `specVersion` and per-node `id` values belong to the codec. They are never shown and never edited.

Acceptance shape: the audit's logic extension sample must show six top-level rows in the outline.

### 6.9 Report

Wire: `serviceRequestSteps[].launchUBERequest`. Native 27.

**Mode control.** `SegmentedControl role="group"`: `Run a report`, `Download an existing report`.

| Label | Control | Wire (`launchUBERequest`) |
|---|---|---|
| Report | `LookupField`. Options show the description, then the report name in `font.mono` | `.reportName` |
| Version | `LookupField`, or a value picker when `Take the version from a value` is on | `.reportVersion`, `.allowVars` |
| Don't wait for it to finish | `SwitchField` | `.fireAndForget` |
| Download the output when it finishes | `SwitchField` | native `downloadImmediately` on the step |

Sections: `Values passed to the report` (row list → `.riValues[]`: `id`, `value`) · `Printing` (→ `.printOptions`: printer, copies, orientation, paper, print immediately, save CSV, save PDL) · `Logging` (`Write the report log` → `.jdeLog`, `Write the debug log` → `.jdeDebugLog`, level → `.reportLoggingLevel`) · `Languages` (→ `.biReportLanguages[]`).

When report lookup is not permitted for the role, the saved values render with the failed-lookup banner from section 1.7, and the fields accept typed names.

### 6.10 Attachments

Wire: `serviceRequestSteps[]`. Native 29.

**Mode control.** `SegmentedControl role="group"`: `Attachments on a record`, `File stored in a table`.

**Attachments on a record** (media objects)

| Label | Control | Wire |
|---|---|---|
| Attachment structure | `LookupField` | native `gtStructureName` |
| Record keys | Row list, one row per key: key name, value | native `moKeys` |
| Action | `SelectField`: List, Read text, Replace text, Add text, Add a link, Upload a file, Download a file, Download all files, Delete | native `action` |
| Add to the end on a new line | `SwitchField` | `.appendOnNewLine` |
| The text is HTML · The text is rich text | `SwitchField` ×2 | `.htmlText`, `.richText` |
| Keep temporary files · Overwrite existing files | `SwitchField` ×2 | `.keepTempFiles`, `.overwriteFile` |

**File stored in a table.** Wire: `.blobTable`, `.blobTableDetails`.

| Label | Control | Wire (`blobTableDetails`) |
|---|---|---|
| Table | `LookupField` | `.tableName`, `.targetType` |
| File column | `LookupField` over the table's columns | `.blobColumnAlias` |
| Action | `SegmentedControl role="group"`: `Read`, `Add`, `Replace`, `Delete` | `.crudOp` |
| File name | `TextField` or a value picker | `.fileName` |
| Remove the uploaded file afterwards | `SwitchField` | `.removeFile` |
| Save the result to · Save the number of rows changed to | `TextField` ×2 | `.statusVariable`, `.numRowsChangedVariable` |
| Which row | Row list: column, type, value | `.blobTableFields[]` (`ddAlias`, `type`, `value`) |

When the action is Add, Replace or Delete, a `StatusBadge tone="warning" icon="alert" label="Changes JD Edwards data"` sits beside the Action control for as long as that choice stands. The same fact drives the risk classifier. The editor and the run confirmation must agree.

Acceptance shape: the audit's attachment sample must open in File stored in a table mode with Add selected.

### 6.11 Watchlist request

Wire: `serviceRequestSteps[].watchlistRequest`. Native 28.

| Label | Control | Wire |
|---|---|---|
| Watchlist | Component picker over watchlists | native `watchlistObjectName` |
| Recount before reading | `SwitchField` | native `forceUpdate` |

Then a row list, `Values to keep`: count, warning threshold, critical threshold, last run time and the rest of the native return set, each with a `Checkbox` and a variable name. Empty picker: `No watchlists found for your role in {environment}`.

### 6.12 Schedule

Wire: root keys. Native 33.

**Mode control.** `SegmentedControl role="group"`: `Every…`, `Cron expression`.

| Mode | Controls → wire |
|---|---|
| Every… | A number `TextField` (`interval`) and a unit `SelectField` (`intervalType`) on one line. Under them, a read-only line: `Runs every {n} minutes` (`intervalMinutes`, computed by the codec, never typed) |
| Cron expression | `TextField` in `font.mono` (`cronString`). Hint, visible under the field: `Five or six fields: minute, hour, day of month, month, day of week`. When the expression parses, a second line reads it back in plain words: `Runs at 02:00 on weekdays`. When it does not parse, the field shows the error `This isn't a valid cron expression. Check the number of fields` |

Always visible: the `Banner tone="info"` from section 3.7.

### 6.13 Cross reference

Wire: root keys. Native 31.

| Label | Control | Wire |
|---|---|---|
| Object type | `LookupField` | `objectType` |
| Direction | `SegmentedControl role="group"`: `Into JD Edwards`, `Out of JD Edwards` | `outbound` |
| Other system's ID | `SegmentedControl role="group"`: `Fixed`, `From a value`, then a `TextField` or a value picker | `thirdPartyAppId` |

Work area, two ordered row lists side by side: `Keys to look up` (`inputKeys[]`) and `Keys returned` (`outputKeys[]`). Under them, an `ActionLink external` labelled `Open the cross-reference table in EnterpriseOne`.

### 6.14 White list

Wire: root keys. Native 32.

`Object type` (`LookupField` → `objectType`), then one ordered row list, `Keys to check` (`inputKeys[]`). Section hint: `The orchestration stops unless these values are on the approved list in EnterpriseOne`. Under it, an `ActionLink external` labelled `Open the white list table in EnterpriseOne`.

---

## 7. Guardrails for implementers

Check every changed file against this list before reporting done. Reviewers audit against it.

**Do**

- Build from `@tamesystems/rondo-ui` only: `Button`, `ActionLink`, `ToggleButton`, `SegmentedControl`, `TextField`, `TextAreaField`, `TextInput`, `SelectField`, `Select`, `LookupField`, `DateField`, `SwitchField`, `Checkbox`, `FilterBar`, `StatusBadge`, `Banner`, `Tooltip`, `Icon`, `ScrollingTable`, `DetailDrawer`, `ModalDialog`, `StateScreen`, and the listbox helpers.
- Take every color from `color.*`, every font size from `typeScale.*`, every radius from `density.radius*`, every shadow from `elevation.*`, every layer from `zIndex.*`, and control and row heights from `density.*`.
- Keep spacing on the 4px grid: 4, 8, 12, 16, 24, 32.
- Write section 1.3, the row list, the value picker and the runtime notice once each, and reuse them.
- Give every option a visible label. Put rules, formats and units in `hint`.
- Render counts with `tabular-nums` and `plural()`. Hide a count that is zero.
- Pair every status with an icon and a text label inside a `StatusBadge` or `Banner`.
- Put each action beside the thing it acts on.
- Keep every user-facing string on one line of source.
- Design and screenshot every state: empty, checking, current, failed, sample data, read-only, missing source.
- Check each screen at 1000px and 640px wide, and in light, dark, high-contrast and `forced-colors`.
- Review rendered screenshots from `pnpm run shots`, not JSX.

**Don't**

- **No eyebrows.** No small uppercase or letter-spaced text above a heading, node, panel or section. No `text-transform: uppercase` anywhere in these files.
- **No fingernails.** No `border-left` or `border-inline-start` thicker than 1px, and no colored left stripe, on any row, card, banner or callout.
- **No nested boxes.** A bordered or shadowed surface never contains another bordered or shadowed surface. Inside the inspector and the editors, hierarchy comes from spacing, a 1px divider, indentation, or one `color.surfaceSubtle` wash. Do not use `card` or `Section` there.
- **No zero-count noise.** Never render `0 inputs`, `0 mappings`, `(0)` or an empty badge.
- **No raw jargon in labels.** Not UDO, OMW, SREQ, BSFN, UBE, XREF, BLOB, QBE. No wire key, enum value, table code, HTTP status or stack trace as a primary label. Wire names appear only as secondary `font.mono` text, in Kept as saved, and as filter keywords.
- **No placeholder abuse.** A placeholder never carries a rule, a format, a unit or an example the user needs. Those go in `hint`.
- **No hardcoded values.** No hex, `rgb()`, `hsl()` or named color. No `px` or `rem` font size. No numeric `z-index`. No literal `'999px'` or `'8px'` radius.
- **No ad-hoc controls.** No raw `<select>`, `<input>`, `<dialog>`, `<button aria-pressed>` or `<button role="tab">`. No hand-rolled switch, tab strip, radio group, modal or tooltip.
- **No vague buttons.** Not `OK`, `Yes`, `Apply`, `Submit`, `Proceed`, `Execute`, `Configure`, `Done`.
- **No ASCII ellipsis.** Use `…`, and only on ongoing states.
- **No mystery icons.** An icon-only button always has an `ariaLabel` and a `Tooltip`. Never more than three in one row.
- **No half-wired controls.** If the codec cannot write an option faithfully, show it read-only under Kept as saved. Never render a control that edits a shadow field, and never a disabled control with no stated reason.
- **No unverified options.** No retry count, no free-text fallback handler, no local text transforms on native steps, and no enum value that is not in a fixture.
- **No silent changes.** Never auto-remove a mapping, an output or a reference the server no longer reports. Flag it and offer the removal.
- **No fake liveness.** Sample and offline data always carry the `Sample data` badge. Never show `Matches JD Edwards` without a reply from the server.
- **No modal for persistent work.** `ModalDialog` is for confirmations, and for the wire view below 1360px. Nothing else in these waves opens a modal.
- **No color-only meaning,** and no white text on a saturated fill.
- **No layout shift.** Reserve the height of status lines and async regions before data arrives.

---

## 8. Confirm before coding

The audit captured field names, not every value or every key. Resolve each item from `SHAPES.md`, `CLIENT-INDEX.md` or a fixture, and record the answer in the codec's own test, before wiring the control. Until an item is resolved, its control is read-only under Kept as saved.

| Item | Needed for | Where to look |
|---|---|---|
| The two `inputFormat` values | 3.1 Input format, the `JDE Standard` pill | ORCH samples. Discovery showed 89 Generic and 86 JDE Standard |
| The full list of input `type` strings, including every date variant | 3.1 Type and Date format | ORCH samples with dates (sample 41), native 07 and 10 |
| The relationship between the raw date `type` string and `dateFormat` | 3.1 Date format | ORCH `inputTypes[]` rows that carry `dateFormat` |
| `defaultValueCode` values | 3.1 Special default | Native `orchestrations.js` near 4351–4619 |
| Where default array rows are stored | 3.1 Default rows | The sample with seven array parents (sample 39), native 51 |
| The item keys of `variableTypes[]` | 3.3 Variables | Any ORCH sample with variables |
| The wire key for a file's name override | 3.2 Files | Native 48, `orchestrations.js` near 9124–9159 |
| How None, Individual and Array map to `acceptingFiles`, `fileProcessing`, `arrayProcessing` | 3.2 Files | Samples 49 and 50 |
| `jobQueue` values and how scope is encoded | 3.6 Job queue | Native `orchestrations.js` 850–882 |
| `monitoringLevel[]` values for the four switches | 3.6 Monitoring | Native `orchestrations.js` 736–768 |
| The shape of `scheduleInput` | 3.7 Schedule | An ORCH sample with a schedule (nine in discovery) |
| The grid "return every row" flag | 4.1 Grid options | Native `orchestrations_output.js` 683–792 |
| The shape of one `assertions` entry | 4.2 Assertions | Native `orchestrations_output.js` 901–1002, `assertions.js` |
| The output script key and how it pairs with `scriptLanguage` | 4.3 Output script | Native encoder key `groovyOutputScript` |
| How JSON, Single file and ZIP map to `isZipOutput`, `useResponseBytes`, `orchOutputFiles[]` | 4.5 File output | Sample 49 and the three discovery objects with file outputs |
| `exceptionProcessType` values, and whether `exceptionProcess` holds the object ID | 5.6 Then run | ORCH step samples |
| The item keys of `excInputs[]` | 5.6 Its inputs | ORCH step samples |
| The unit of `whileLoopWait` | 5.5 While loop | Oracle's While step documentation |
| `allowInputObject`, `numberThreads`, `resumingOrch` placement on the step | 5.5 Run behavior | Native `orchestrations.js` 7266–7288 and 7380–7385 |
| `formActions[].action` values and which controls each applies to | 6.2 Actions | Sample 12 (three forms, ten actions) |
| `dataServiceType`, `targetType`, condition `operator` and aggregation function values | 6.3 Data request | Samples 1, 3 and 13 |
| Rule `operator` and `type` values | 6.4 Rule | Sample 15 |
| `connectionType` and `endpointType` values per connector mode | 6.5 Connector | Samples 8, 25 and 26 |
| Message recipient shapes for To, Cc and Bcc | 6.7 Message | Sample 19 |
| Media object keys (`gtStructureName`, `moKeys`, `action` values) | 6.10 Attachments | Native `attachments.js` 366–479 |
| `intervalType` values | 6.12 Schedule | Sample 18 |

---

## 9. Screenshot states for sign-off

Each wave is reviewed from rendered captures, at 1000×760 and at 640px wide, in light and dark. Add these states to the shot list.

**OP1-A**

1. Start selected, Inputs open, with six inputs including one array parent and its children.
2. Start selected, filter set to `file`, showing matches across Files and Inputs with highlights and the match count.
3. Start with all sections collapsed, showing header summaries. One capture of a configured orchestration, one of an empty one (no summaries, `Takes no inputs` on the node).
4. End selected, Outputs open, with a grid expanded, one indeterminate group checkbox and one `Missing source` row.
5. End selected, Output script open, with the runtime notice showing.
6. A step selected, Mappings open at the standard width, with one row each of Mapped, Uses default, Required and Missing source.
7. The same step in the wide dock.
8. The wire view docked at 1440px and in the dialog at 1000px.
9. If this step fails, with Continue chosen and an orchestration handler with two inputs.
10. The insert palette open, and again filtered to `rep`.
11. The 15-step branched sample at 1000px, with keyboard focus on a branch step and End selected.
12. A read-only orchestration, with the reserve banner.
13. `forced-colors: active`, with Start selected and focused.

**OP1-B**: for each of the eight editors, one capture loaded with the audit sample named in its section, one empty new component, and one at 640px.

**OP1-C**: for each of the six editors, one loaded and one empty capture. For Attachments, one capture in each mode.
